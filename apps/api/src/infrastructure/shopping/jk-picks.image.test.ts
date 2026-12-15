import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  clearJkImageCache,
  localImageExists,
  pickFirstVerifiedImage,
  resolveJkImageCandidate,
  verifyImageCandidate,
  verifyRemoteImage,
  type JkImageContext,
} from "./jk-picks.image";

const tmpDir = mkdtempSync(path.join(os.tmpdir(), "jkpick-img-"));
const existingFile = "present.jpg";
writeFileSync(path.join(tmpDir, existingFile), "fake-bytes");

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

const ctx: JkImageContext = {
  uploadsDir: tmpDir,
  apiPublicUrl: "http://localhost:4000",
  uploadsUrlPrefix: "/jkpick-uploads",
};

function imageResponse(contentType = "image/jpeg"): Response {
  return new Response("binary", { status: 200, headers: { "Content-Type": contentType } });
}

describe("resolveJkImageCandidate", () => {
  it("passes through absolute http(s) URLs", () => {
    expect(resolveJkImageCandidate("https://cdn.example.com/a.jpg", ctx)).toEqual({
      kind: "remote",
      url: "https://cdn.example.com/a.jpg",
    });
  });

  it("rewrites /uploads paths to a served API URL with a file path", () => {
    const candidate = resolveJkImageCandidate("/uploads/present.jpg", ctx);
    expect(candidate).toEqual({
      kind: "local",
      url: "http://localhost:4000/jkpick-uploads/present.jpg",
      filePath: path.join(tmpDir, "present.jpg"),
    });
  });

  it("accepts a bare filename", () => {
    expect(resolveJkImageCandidate("present.jpg", ctx)).toMatchObject({ kind: "local" });
  });

  it("rejects empty, traversal and unsupported values", () => {
    expect(resolveJkImageCandidate("", ctx)).toBeNull();
    expect(resolveJkImageCandidate("   ", ctx)).toBeNull();
    expect(resolveJkImageCandidate("/uploads/../../etc/passwd", ctx)).toBeNull();
    expect(resolveJkImageCandidate("/uploads/a%2Fb.jpg", ctx)).toBeNull();
    expect(resolveJkImageCandidate("/uploads/x.jpg", { ...ctx, uploadsDir: "" })).toBeNull();
  });
});

describe("verification", () => {
  it("checks local file existence", () => {
    expect(localImageExists(path.join(tmpDir, existingFile))).toBe(true);
    expect(localImageExists(path.join(tmpDir, "missing.jpg"))).toBe(false);
  });

  it("verifies only image content types", async () => {
    clearJkImageCache();
    const fetchImpl = vi.fn(async () => imageResponse("image/webp"));
    expect(
      await verifyRemoteImage("https://cdn.example.com/a.webp", {
        timeoutMs: 100,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).toBe(true);

    clearJkImageCache();
    const htmlFetch = vi.fn(async () => imageResponse("text/html"));
    expect(
      await verifyRemoteImage("https://cdn.example.com/page", {
        timeoutMs: 100,
        fetchImpl: htmlFetch as unknown as typeof fetch,
      }),
    ).toBe(false);
  });

  it("treats non-ok responses and network errors as unverified", async () => {
    clearJkImageCache();
    const notFound = vi.fn(async () => new Response("nope", { status: 404 }));
    expect(
      await verifyRemoteImage("https://cdn.example.com/404.jpg", {
        timeoutMs: 100,
        fetchImpl: notFound as unknown as typeof fetch,
      }),
    ).toBe(false);

    clearJkImageCache();
    const throws = vi.fn(async () => {
      throw new Error("network");
    });
    expect(
      await verifyRemoteImage("https://cdn.example.com/boom.jpg", {
        timeoutMs: 100,
        fetchImpl: throws as unknown as typeof fetch,
      }),
    ).toBe(false);
  });

  it("verifies local candidates by file existence and remote ones by fetch", async () => {
    const local = resolveJkImageCandidate("/uploads/present.jpg", ctx);
    expect(
      await verifyImageCandidate(local!, { timeoutMs: 100, fetchImpl: (async () => {
        throw new Error("should not fetch local");
      }) as unknown as typeof fetch }),
    ).toBe(true);
  });

  it("picks the first verified image, skipping invalid entries", async () => {
    clearJkImageCache();
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("missing")) return new Response("no", { status: 404 });
      return imageResponse();
    });
    const picked = await pickFirstVerifiedImage(
      ["/uploads/missing.jpg", "/uploads/present.jpg", "https://cdn.example.com/ok.jpg"],
      ctx,
      { timeoutMs: 100, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(picked?.url).toBe("http://localhost:4000/jkpick-uploads/present.jpg");
  });

  it("returns null when no image verifies", async () => {
    clearJkImageCache();
    const picked = await pickFirstVerifiedImage(["/uploads/missing.jpg"], ctx, {
      timeoutMs: 100,
      fetchImpl: (async () => new Response("no", { status: 404 })) as unknown as typeof fetch,
    });
    expect(picked).toBeNull();
  });
});
