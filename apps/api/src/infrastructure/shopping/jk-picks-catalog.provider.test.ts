import { afterEach, describe, expect, it, vi } from "vitest";
import { JkPicksCatalogProvider, type JkPicksRepository } from "./jk-picks-catalog.provider";
import type { JkPicksConfig } from "./jk-picks.config";
import type { JkImageCandidate } from "./jk-picks.image";
import type { JkRawProduct } from "./jk-picks.mapper";

function httpConfig(): JkPicksConfig {
  return {
    mode: "http",
    enabled: true,
    mongoUri: "",
    dbName: "asquare-mens-wear",
    uploadsDir: "C:/jkpick/uploads",
    uploadsUrlPrefix: "/jkpick-uploads",
    apiUrl: "http://localhost:5005/api",
    storeUrl: "http://localhost:3000",
    timeoutMs: 500,
    imageTimeoutMs: 500,
    apiPublicUrl: "http://localhost:4000",
  };
}

function mongoConfig(): JkPicksConfig {
  return {
    ...httpConfig(),
    mode: "mongo",
    mongoUri: "mongodb://localhost:27017",
  };
}

const catalogue = {
  success: true,
  products: [
    {
      _id: "1",
      name: "Slim Fit Oxford Shirt",
      slug: "slim-fit-oxford-shirt",
      description: "A crisp oxford shirt.",
      brand: "JK Basics",
      category: "shirts",
      subCategory: "Formal Shirts",
      tags: ["formal", "office"],
      price: 1999,
      discountPrice: 1297,
      images: ["/uploads/oxford.jpg", "/uploads/oxford-2.jpg"],
      variants: [
        { size: "M", color: "Blue", stock: 9, sku: "OX-M-BL" },
        { size: "L", color: "Blue", stock: 0, sku: "OX-L-BL" },
        { size: "M", color: "White", stock: 4, sku: "OX-M-WH" },
      ],
      rating: 4.6,
      numReviews: 18,
    },
    {
      name: "Leather Derby Shoes",
      slug: "leather-derby-shoes",
      category: "footwear",
      price: 4999,
      discountPrice: null,
      images: ["https://images.example.com/derby.jpg"],
      variants: [{ size: "9", color: "Brown", stock: 3, sku: "DER-9-BR" }],
      rating: null,
      numReviews: 0,
    },
    {
      name: "Broken Variant Product",
      slug: "broken-variant-product",
      category: "shirts",
      price: 1000,
      images: ["/uploads/broken.jpg"],
      variants: [{ color: "Black", stock: 1 }],
    },
  ],
  total: 3,
  page: 1,
  pages: 1,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const verifyAll: (candidate: JkImageCandidate) => Promise<boolean> = async () => true;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("JkPicksCatalogProvider (http mode)", () => {
  it("maps real JK Pick products with effective price, stock and rewritten asset URLs", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(catalogue));
    const provider = new JkPicksCatalogProvider(httpConfig(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      verifyImage: verifyAll,
    });

    const result = await provider.search({
      query: "formal shirt",
      category: "upperwear",
      audience: "men",
      page: 1,
      limit: 12,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const requested = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(requested.pathname).toBe("/api/products");
    expect(requested.searchParams.get("keyword")).toBe("formal shirt");
    expect(requested.searchParams.get("category")).toBeNull();

    expect(result.providerId).toBe("jk_picks");
    expect(result.providerLabel).toBe("JK Pick");
    expect(result.source).toBe("api");
    expect(result.products).toHaveLength(2);

    const shirt = result.products[0];
    expect(shirt).toMatchObject({
      id: "jkp_slim-fit-oxford-shirt",
      title: "Slim Fit Oxford Shirt",
      brand: "JK Basics",
      imageUrl: "http://localhost:4000/jkpick-uploads/oxford.jpg",
      price: 1297,
      originalPrice: 1999,
      currency: "INR",
      discountPercent: 35,
      store: "JK Pick",
      sourceLabel: "JK Pick",
      buyUrl: "http://localhost:3000/product/slim-fit-oxford-shirt",
      category: "Formal Shirts",
      audience: "men",
      inStock: true,
      productIdentifier: "OX-M-BL",
    });
    expect(shirt?.sizes).toEqual(["M"]);
    expect(shirt?.colors).toEqual(["Blue", "White"]);
    expect(shirt?.styleTags).toEqual(expect.arrayContaining(["western", "formal"]));
    expect(shirt?.priceVerifiedAt).toBeTruthy();

    const broken = result.products[1];
    expect(broken?.id).toBe("jkp_broken-variant-product");
    expect(broken?.colors).toEqual(["Black"]);
  });

  it("does not query JK Pick for women's or unisex requests", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(catalogue));
    const provider = new JkPicksCatalogProvider(httpConfig(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      verifyImage: verifyAll,
    });
    const result = await provider.search({ query: "dress", audience: "women" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.products).toEqual([]);
    expect(result.notice).toMatch(/men/i);
  });

  it("degrades gracefully when the local JK Pick API is offline", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ message: "offline" }, 503));
    const provider = new JkPicksCatalogProvider(httpConfig(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      verifyImage: verifyAll,
    });
    const result = await provider.search({ query: "shirt", audience: "men" });

    expect(result.products).toEqual([]);
    expect(result.notice).toMatch(/unreachable/i);
    expect(provider.connectionState).toBe("temporarily_unavailable");
    expect(provider.health().status).toBe("unhealthy");
  });

  it("loads a single product by prefixed id", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ success: true, product: catalogue.products[0] }),
    );
    const provider = new JkPicksCatalogProvider(httpConfig(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      verifyImage: verifyAll,
    });
    const product = await provider.getById("jkp_slim-fit-oxford-shirt");

    const requested = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(requested.pathname).toBe("/api/products/slim-fit-oxford-shirt");
    expect(product?.id).toBe("jkp_slim-fit-oxford-shirt");
    expect(await provider.getById("livostyle-shirt")).toBeNull();
  });
});

describe("JkPicksCatalogProvider (mongo mode)", () => {
  const shirt: JkRawProduct = {
    name: "Tailored Slim Fit Formal Shirt",
    slug: "tailored-slim-fit-formal-shirt",
    category: "shirts",
    subCategory: "Formal Shirts",
    tags: ["formal"],
    price: 1899,
    discountPrice: 1499,
    images: ["/uploads/formal-shirt.jpg"],
    variants: [{ size: "M", color: "White", stock: 5, sku: "TS-M-WH" }],
  };
  const shoes: JkRawProduct = {
    name: "Full Grain Leather Oxford Shoes",
    slug: "full-grain-leather-oxford-shoes",
    category: "footwear",
    price: 3499,
    images: ["https://images.example.com/oxford.jpg"],
    variants: [{ size: "9", color: "Brown", stock: 2 }],
  };
  const broken: JkRawProduct = {
    name: "Ghost Formal Shirt",
    slug: "ghost-formal-shirt",
    category: "shirts",
    price: 999,
    images: ["https://images.example.com/missing.jpg"],
  };

  function repository(rows: JkRawProduct[]): JkPicksRepository {
    return {
      find: vi.fn(async () => rows),
      findBySlug: vi.fn(async (slug: string) => rows.find((row) => row.slug === slug) ?? null),
    };
  }

  it("reads directly from the injected repository and drops unverified images", async () => {
    const repo = repository([broken, shirt, shoes]);
    const provider = new JkPicksCatalogProvider(mongoConfig(), {
      repository: repo,
      verifyImage: async (candidate) =>
        !(candidate.kind === "remote" && candidate.url.includes("missing")),
    });

    const result = await provider.search({
      query: "formal shirt",
      category: "upperwear",
      audience: "men",
    });

    expect(repo.find).toHaveBeenCalledTimes(1);
    expect(result.products.map((product) => product.id)).toEqual([
      "jkp_tailored-slim-fit-formal-shirt",
    ]);
    expect(result.products[0]?.imageUrl).toBe(
      "http://localhost:4000/jkpick-uploads/formal-shirt.jpg",
    );
  });

  it("filters out products whose resolved slot does not match the request", async () => {
    const repo = repository([shirt, shoes]);
    const provider = new JkPicksCatalogProvider(mongoConfig(), {
      repository: repo,
      verifyImage: verifyAll,
    });

    const result = await provider.search({ query: "shoes", category: "footwear", audience: "men" });
    expect(result.products.map((product) => product.id)).toEqual([
      "jkp_full-grain-leather-oxford-shoes",
    ]);
  });

  it("loads a single product by prefixed id via the repository", async () => {
    const repo = repository([shirt]);
    const provider = new JkPicksCatalogProvider(mongoConfig(), {
      repository: repo,
      verifyImage: verifyAll,
    });

    const product = await provider.getById("jkp_tailored-slim-fit-formal-shirt");
    expect(product?.id).toBe("jkp_tailored-slim-fit-formal-shirt");
    expect(repo.findBySlug).toHaveBeenCalledWith("tailored-slim-fit-formal-shirt");
  });
});
