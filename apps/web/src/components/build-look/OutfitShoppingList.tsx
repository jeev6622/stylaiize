"use client";

import { AlertTriangle, ExternalLink } from "lucide-react";
import type { BuildLookShopResult, ShopAudience } from "@stylaiize/shared";
import { ProductCard } from "@/components/products/ProductCard";
import { marketplaceSearchLinks } from "@/lib/utils";
import type { OutfitItem } from "./types";

interface OutfitShoppingListProps {
  result: BuildLookShopResult | null;
  items?: OutfitItem[];
  audience?: ShopAudience;
  notice?: string | null;
  activeItemId?: string | null;
  onSelect?: (itemId: string) => void;
}

function buildFallbackQuery(
  itemName: string,
  searchQuery?: string | null,
  audience?: ShopAudience,
  color?: string | null,
): string {
  const base = itemName.trim();
  const normalizedBase = base.toLowerCase();
  const parts: string[] = [];

  const inferredAudience =
    audience === "men" || audience === "women"
      ? audience === "men"
        ? "men's"
        : "women's"
      : searchQuery?.toLowerCase().startsWith("men's ")
        ? "men's"
        : searchQuery?.toLowerCase().startsWith("women's ")
          ? "women's"
          : "";

  if (inferredAudience && !/\b(men|men's|women|women's|unisex)\b/i.test(normalizedBase)) {
    parts.push(inferredAudience);
  }
  const cleanColor = color?.trim();
  if (cleanColor && !normalizedBase.includes(cleanColor.toLowerCase())) {
    parts.push(cleanColor);
  }
  if (base) parts.push(base);

  return parts.join(" ").trim() || searchQuery?.trim() || "";
}

function ExternalMarketplaceCard({
  query,
  reason,
}: {
  query: string;
  reason?: string | null;
}) {
  const links = marketplaceSearchLinks(query);

  return (
    <div className="flex h-full min-h-[180px] flex-col justify-between rounded-2xl border border-white/10 bg-white/[0.03] p-4">
      <div>
        <p className="text-xs font-medium text-slate-200">Find this piece online</p>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
          {reason || "No verified in-app listing found. Search this item directly on:"}
        </p>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {links.map((link) => (
          <a
            key={link.store}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-300/30 bg-cyan-300/10 px-3 py-1.5 text-xs font-semibold text-cyan-100 transition-colors hover:bg-cyan-300/20"
          >
            {link.store}
            <ExternalLink className="h-3 w-3" />
          </a>
        ))}
      </div>
    </div>
  );
}

export function OutfitShoppingList({
  result,
  items = [],
  audience = "all",
  notice,
  activeItemId = null,
  onSelect,
}: OutfitShoppingListProps) {
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const displayMatches =
    result && result.matches.length > 0
      ? result.matches
      : items.map((item) => ({
          itemId: item.id,
          itemName: item.name,
          searchQuery: buildFallbackQuery(item.name, null, audience, item.color),
          status: "no_product" as const,
          reason: null,
          product: null,
          alternatives: [],
          comparison: null,
          availability: null,
        }));

  if (displayMatches.length === 0) {
    return (
      <section className="rounded-3xl border border-white/10 bg-slate-950/60 p-6 backdrop-blur-xl">
        <h2 className="text-lg font-semibold text-white">Shopping list</h2>
        <p className="mt-3 text-sm text-slate-400">
          Run product search to see verified listings for each recommended item.
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-5 rounded-3xl border border-white/10 bg-slate-950/60 p-5 backdrop-blur-xl sm:p-6">
      <div>
        <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-cyan-300">
          Shopping list
        </p>
        <h2 className="mt-2 text-xl font-semibold text-white">Verified products for this look</h2>
      </div>

      {notice ? (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <p className="text-xs leading-relaxed text-amber-100/80">{notice}</p>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {displayMatches.map((match) => {
          const isActive = activeItemId === match.itemId;
          const item = itemsById.get(match.itemId);
          const fallbackQuery = buildFallbackQuery(
            match.itemName,
            match.searchQuery,
            audience,
            item?.color,
          );
          return (
            <div
              key={match.itemId}
              onClick={() => onSelect?.(match.itemId)}
              className={`cursor-pointer space-y-2 rounded-2xl p-1 transition-colors ${
                isActive ? "bg-cyan-400/10 ring-1 ring-cyan-300/40" : "hover:bg-white/[0.03]"
              }`}
            >
              <p className="truncate px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {match.itemName}
              </p>
              {match.product ? (
                <ProductCard product={match.product} />
              ) : (
                <ExternalMarketplaceCard query={fallbackQuery} reason={match.reason} />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
