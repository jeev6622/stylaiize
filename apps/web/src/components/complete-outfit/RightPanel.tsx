"use client";

import { useCallback, useState } from "react";
import { ArrowRight, EyeOff, RefreshCcw, ScanLine, Tag, Trash2, ImageOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { apiClient } from "@/lib/api";
import { API_ENDPOINTS } from "@stylaiize/shared";
import { formatCurrency } from "@/lib/utils";
import type { Product } from "@stylaiize/shared";
import type { OutfitItem } from "@/components/build-look/types";
import type { BuilderItem } from "@/lib/complete-outfit-builder";
import { isVtonRenderableCategory, tryOnCategoryLabel } from "@/lib/complete-outfit-builder";
import { motion } from "framer-motion";

interface RightPanelProps {
  items: BuilderItem[];
  onReplaceItem: (itemId: string) => void;
  onTryOnItem: (item: BuilderItem) => void;
  onShopItem: (product: Product | null) => void;
}

function itemImage(item: BuilderItem): string | null {
  return item.selectedProduct.product?.imageUrl ?? null;
}

function itemPrice(item: BuilderItem): string {
  const product = item.selectedProduct.product;
  if (!product) return "Price on request";
  return formatCurrency(product.price);
}

function itemOriginalPrice(item: BuilderItem): string | null {
  const product = item.selectedProduct.product;
  if (!product || !product.originalPrice) return null;
  return formatCurrency(product.originalPrice);
}

export function RightPanel({
  items,
  onReplaceItem,
  onTryOnItem,
  onShopItem,
}: RightPanelProps) {
  const [expandedItem, setExpandedItem] = useState<string | null>(null);

  const handleTryOn = useCallback((item: BuilderItem) => {
    if (!item.selectedProduct.product) return;
    onTryOnItem(item);
  }, [onTryOnItem]);

  const handleReplace = useCallback((itemId: string) => {
    onReplaceItem(itemId);
  }, [onReplaceItem]);

  const handleShop = useCallback((product: Product | null) => {
    onShopItem(product);
  }, [onShopItem]);

  const renderableItems = items.filter((i) => i.isRenderable);
  const referenceItems = items.filter((i) => !i.isRenderable);

  return (
    <section className="flex flex-col gap-5 h-full">
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            Selected products
          </h3>
          <span className="text-[10px] font-semibold uppercase tracking-[0.22em] text-cyan-300">
            Verified & shoppable
          </span>
        </div>
        <div className="flex flex-col gap-2">
          {items.length === 0 ? (
            <div className="rounded-xl border border-white/10 bg-black/20 p-4 text-center text-xs text-slate-500">
              No products selected yet. Search for items to add to your outfit.
            </div>
          ) : (
            <>
              {items.map((item) => (
                <motion.div
                  key={item.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="group relative rounded-xl border border-white/10 bg-white/5 p-3 hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <div className="flex items-start gap-3">
                    <div className="flex-shrink-0 relative w-16 h-20 rounded-lg overflow-hidden bg-black/30 border border-white/5">
                      {itemImage(item) ? (
                        <img
                          src={itemImage(item)!}
                          alt={item.name}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="h-full w-full flex items-center justify-center text-slate-600">
                          <ImageOff className="h-5 w-5" />
                        </div>
                      )}
                      {item.isRenderable ? (
                        <span className="absolute top-1 right-1 rounded bg-emerald-400/20 px-1.5 py-0.5 text-[10px] text-emerald-100 border border-emerald-400/40">
                          Renderable
                        </span>
                      ) : (
                        <span className="absolute top-1 right-1 rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] text-amber-100 border border-amber-400/40">
                          Reference
                        </span>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-1 mb-1">
                        <h4 className="font-medium text-sm text-foreground line-clamp-1">
                          {item.name}
                        </h4>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 w-6 p-1"
                          onClick={() => handleReplace(item.id)}
                          disabled={!item.selectedProduct.product}
                        >
                          <RefreshCcw className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      <p className="text-xs text-slate-400">
                        {item.category}
                      </p>
                      <div className="mt-1.5 flex items-baseline gap-1">
                        <span className="font-semibold text-foreground">
                          {itemPrice(item)}
                        </span>
                        {itemOriginalPrice(item) && (
                          <span className="text-xs text-slate-500 line-through">
                            {itemOriginalPrice(item)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="absolute top-1 left-1 flex h-5 w-5 items-center justify-center rounded-full bg-white/90 backdrop-blur text-ink">
                    <ScanLine className="h-3 w-3 text-primary" />
                  </div>
                </motion.div>
              ))}
            </>
          )}
        </div>
      </div>

      <Separator />

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-foreground">
          Try on individually
        </h3>
        <p className="text-xs text-slate-500">
          Preview one garment at a time on your photo.
        </p>
        <div className="flex flex-col gap-1.5 mt-2">
          {renderableItems.length === 0 ? (
            <p className="text-xs text-slate-500">
              No renderable garments in this outfit yet.
            </p>
          ) : (
            <>
              {renderableItems.map((item) => (
                <Button
                  key={item.id}
                  type="button"
                  variant="outline"
                  className="w-full gap-2 text-left text-xs"
                  onClick={() => handleTryOn(item)}
                  disabled={!item.selectedProduct.product}
                >
                  <span className="flex items-center gap-2">
                    <span className="h-3.5 w-3.5 shrink-0" />
                    {tryOnCategoryLabel(item.category)}
                  </span>
                  {!item.selectedProduct.product && (
                    <span className="ml-auto text-slate-500">
                      Add product first
                    </span>
                  )}
                </Button>
              ))}
            </>
          )}
        </div>
      </div>

      <Separator />

      {referenceItems.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            Shown as reference
          </h3>
          <p className="text-xs text-slate-500">
            These items cannot be rendered by the current try-on model but are
            still part of your look.
          </p>
          <div className="flex flex-col gap-1.5 mt-2">
            {referenceItems.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-2 rounded-lg bg-white/5 p-2 text-xs"
              >
                <ImageOff className="h-3.5 w-3.5 text-slate-500" />
                <span className="flex-1 truncate text-slate-300">
                  {item.name}
                </span>
                <span className="text-slate-500">{item.renderReason}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-auto pt-4">
        <Button
          type="button"
          variant="outline"
          className="w-full gap-2"
          onClick={() => onShopItem(null)}
        >
          <ArrowRight className="h-4 w-4" />
          Shop all products
        </Button>
      </div>
    </section>
  );
}
