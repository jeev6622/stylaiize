import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "@/app";
import { env } from "@/config/env";
import { signAccessToken } from "@/utils/jwt";
import { resetAIProvider } from "@/infrastructure/ai/factory";
import { registerDemoUserRepository } from "@/infrastructure/repos/user.repo";
import { InMemoryUserRepository } from "@/infrastructure/repos/memory/user.memory.repo";
import { registerDemoWardrobeRepository } from "@/infrastructure/repos/wardrobe.repo";
import { InMemoryWardrobeRepository } from "@/infrastructure/repos/memory/wardrobe.memory.repo";
import { registerDemoFashionMemoryRepository } from "@/infrastructure/repos/fashion-memory.repo";
import { InMemoryFashionMemoryRepository } from "@/infrastructure/repos/memory/fashion-memory.memory.repo";
import {
  conversationRepository,
  registerDemoConversationRepository,
} from "@/infrastructure/repos/conversation.repo";
import { InMemoryConversationRepository } from "@/infrastructure/repos/memory/conversation.memory.repo";

const app = createApp();

const original = {
  AI_PROVIDER: env.AI_PROVIDER,
  GEMINI_API_KEY: env.GEMINI_API_KEY,
  GEMINI_MODEL: env.GEMINI_MODEL,
  GEMINI_FALLBACK_MODEL: env.GEMINI_FALLBACK_MODEL,
  AI_MAX_RETRIES: env.AI_MAX_RETRIES,
  AI_RETRY_BASE_DELAY_MS: env.AI_RETRY_BASE_DELAY_MS,
  AI_RETRY_MAX_DELAY_MS: env.AI_RETRY_MAX_DELAY_MS,
};

const SUCCESS_BODY = {
  candidates: [{ content: { parts: [{ text: "Wear the navy blazer." }] } }],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function errorResponse(status: number, message: string): Response {
  return jsonResponse({ error: { code: status, message, status } }, status);
}

function sseTextFrame(text: string): string {
  return `data: ${JSON.stringify({
    candidates: [{ content: { parts: [{ text }] } }],
  })}\n\n`;
}

function sseThenError(text: string): Response {
  const encoder = new TextEncoder();
  let step = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (step === 0) {
        step += 1;
        controller.enqueue(encoder.encode(sseTextFrame(text)));
        return;
      }
      controller.error(new DOMException("aborted", "AbortError"));
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

let token: string;
let userId: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  const userRepository = new InMemoryUserRepository();
  registerDemoUserRepository(userRepository);
  registerDemoWardrobeRepository(new InMemoryWardrobeRepository());
  registerDemoFashionMemoryRepository(new InMemoryFashionMemoryRepository());

  const user = await userRepository.create({
    name: "Chat Tester",
    email: "chat-retry@example.com",
    emailVerified: true,
  });
  userId = user.id;
  token = signAccessToken({ sub: user.id, role: "user" });
});

beforeEach(() => {
  env.AI_PROVIDER = "gemini";
  env.GEMINI_API_KEY = "test-key";
  env.GEMINI_MODEL = "primary";
  env.GEMINI_FALLBACK_MODEL = "";
  env.AI_MAX_RETRIES = 3;
  env.AI_RETRY_BASE_DELAY_MS = 1;
  env.AI_RETRY_MAX_DELAY_MS = 2;
  resetAIProvider();
  registerDemoConversationRepository(new InMemoryConversationRepository());
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(env, original);
  resetAIProvider();
});

function auth(): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

async function allMessages() {
  const conversations = await conversationRepository().findByUserId(userId);
  return conversations.flatMap((c) => c.messages);
}

describe("POST /api/v1/chat retry persistence", () => {
  it("retries a transient 503 and stores exactly one user and one assistant message", async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(503, "This model is under high demand"))
      .mockResolvedValueOnce(jsonResponse(SUCCESS_BODY));

    const res = await request(app)
      .post("/api/v1/chat")
      .set(auth())
      .send({ content: "What should I wear tonight?" });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const messages = await allMessages();
    expect(messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(messages.filter((m) => m.role === "assistant")).toHaveLength(1);
    expect(messages.find((m) => m.role === "assistant")?.content).toBe(
      "Wear the navy blazer.",
    );
  });

  it("stores the user message once and no assistant message on a persistent failure", async () => {
    fetchMock.mockResolvedValue(errorResponse(503, "persistent outage"));

    const res = await request(app)
      .post("/api/v1/chat")
      .set(auth())
      .send({ content: "Still there?" });

    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe("AI_UNAVAILABLE");
    // 1 initial + 3 retries
    expect(fetchMock).toHaveBeenCalledTimes(4);

    const messages = await allMessages();
    expect(messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(messages.filter((m) => m.role === "assistant")).toHaveLength(0);
  });

  it("does not retry a 401 and returns a safe auth error", async () => {
    fetchMock.mockResolvedValue(errorResponse(401, "API key not valid"));

    const res = await request(app)
      .post("/api/v1/chat")
      .set(auth())
      .send({ content: "Hello" });

    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe("AI_AUTH_ERROR");
    expect(res.body.error?.message).not.toMatch(/API key/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("replays a completed request instead of duplicating messages", async () => {
    fetchMock.mockResolvedValue(jsonResponse(SUCCESS_BODY));
    const body = {
      content: "What should I wear tonight?",
      clientMessageId: "11111111-1111-4111-8111-111111111111",
    };

    const first = await request(app).post("/api/v1/chat").set(auth()).send(body);
    const second = await request(app).post("/api/v1/chat").set(auth()).send(body);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.message?.id).toBe(first.body.message?.id);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const messages = await allMessages();
    expect(messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(messages.filter((m) => m.role === "assistant")).toHaveLength(1);
  });

  it("keeps the persisted user message when the provider network fails", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    const res = await request(app)
      .post("/api/v1/chat")
      .set(auth())
      .send({ content: "Network please" });

    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe("AI_NETWORK_ERROR");

    const messages = await allMessages();
    expect(messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(messages.filter((m) => m.role === "assistant")).toHaveLength(0);
  });

  it("returns a safe empty-response error and does not store an empty reply", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ candidates: [] }));

    const res = await request(app)
      .post("/api/v1/chat")
      .set(auth())
      .send({ content: "Say something" });

    expect(res.status).toBe(502);
    expect(res.body.error?.code).toBe("AI_EMPTY_RESPONSE");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const messages = await allMessages();
    expect(messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(messages.filter((m) => m.role === "assistant")).toHaveLength(0);
  });

  it("persists a partial stream reply and sends an error instead of done", async () => {
    fetchMock.mockResolvedValueOnce(sseThenError("Partial advice"));

    const res = await request(app)
      .post("/api/v1/chat?stream=true")
      .set(auth())
      .send({ content: "Stream please" });

    expect(res.status).toBe(200);
    expect(res.text).toContain('"type":"token"');
    expect(res.text).toContain('"type":"error"');
    expect(res.text).not.toContain('"type":"done"');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const messages = await allMessages();
    const user = messages.filter((m) => m.role === "user");
    const assistant = messages.filter((m) => m.role === "assistant");
    expect(user).toHaveLength(1);
    expect(assistant).toHaveLength(1);
    expect(assistant[0].content).toBe("Partial advice");
    expect(assistant[0].context).toMatchObject({ incomplete: true });
  });
});
