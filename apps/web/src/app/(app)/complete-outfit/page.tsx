"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, RotateCcw, Save, ScanLine } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { apiClient } from "@/lib/api";
import {
  API_ENDPOINTS,
  BUILD_LOOK_CATEGORY_TO_ITEM_TYPE,
  type BuildLookStyle,
  type BuildLookShopResult,
  type BuildYourLookData,
  type Product,
} from "@stylaiize/shared";
import type { OutfitItem } from "@/components/build-look/types";
import {
  BuilderState,
  EMPTY_BUILDER_STATE,
  buildBuilderItems,
  buildTryOnItemInputs,
  builderIsOverBudget,
  builderRemainingBudget,
  builderSavings,
  builderTotalCost,
  formatMoney,
  isVtonRenderableCategory,
} from "@/lib/complete-outfit-builder";
import { LeftPanel } from "@/components/complete-outfit/LeftPanel";
import { CenterPanel } from "@/components/complete-outfit/CenterPanel";
import { RightPanel } from "@/components/complete-outfit/RightPanel";
import { BudgetBar } from "@/components/complete-outfit/BudgetBar";

const STYLE_MAP: Record<string, string> = {
  formal: "classic",
  casual: "casual",
  smart_casual: "modern",
  streetwear: "streetwear",
  minimal: "minimal",
  premium: "luxury",
  traditional: "traditional",
};

function budgetToBand(value: number | null): string {
  if (!value) return "premium";
  if (value <= 2000) return "2000";
  if (value <= 5000) return "5000";
  if (value <= 10000) return "10000";
  return "premium";
}

function toOutfitItems(look: BuildYourLookData): OutfitItem[] {
  return look.items.map((item, index) => ({
    id: item.id,
    index,
    name: item.name,
    subtitle: item.subtitle,
    description: item.description,
    price: item.price,
    brand: item.brand ?? null,
    material: item.material,
    color: item.color,
    size: item.size,
    rating: item.rating,
    store: item.store,
    imageUrl: item.imageUrl,
    hotspotPosition: [0, 1, 0],
    category: item.category,
  }));
}

export default function CompleteOutfitPage() {
  const [state, setState] = useState<BuilderState>(EMPTY_BUILDER_STATE);
  const [look, setLook] = useState<BuildYourLookData | null>(null);
  const [shopResult, setShopResult] = useState<BuildLookShopResult | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isShopping, setIsShopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replacingItemId, setReplacingItemId] = useState<string | null>(null);
  const generateRef = useRef(0);
  const shopRef = useRef(0);

  const items = useMemo(() => {
    if (!look) return [];
    return buildBuilderItems(toOutfitItems(look), shopResult, state.audience);
  }, [look, shopResult, state.audience]);

  const totalCost = useMemo(() => builderTotalCost(state), [state]);
  const remainingBudget = useMemo(() => builderRemainingBudget(state), [state]);
  const overBudget = useMemo(() => builderIsOverBudget(state), [state]);
  const savings = useMemo(() => builderSavings(state), [state]);

  const handleBuild = useCallback(async () => {
    if (!state.eventName.trim()) {
      setError("Please enter an event name.");
      return;
    }
    const token = ++generateRef.current;
    setIsGenerating(true);
    setError(null);
    setShopResult(null);
    setLook(null);
    try {
      const res = await apiClient.post<{ look: BuildYourLookData }>(
        API_ENDPOINTS.buildYourLook.generate,
        {
          eventName: state.eventName,
          audience: state.audience,
          occasion: state.occasion ?? undefined,
          style: STYLE_MAP[state.style ?? "modern"] as BuildLookStyle,
          budget: budgetToBand(state.budgetInr),
          ...(state.colors.length > 0 ? { colors: state.colors } : {}),
        },
        { timeoutMs: 120_000 },
      );
      if (generateRef.current !== token) return;
      setLook(res.look);
      toast.success("Your look is ready.");
      void runShop(res.look);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Could not build your look. Please try again.",
      );
    } finally {
      setIsGenerating(false);
    }
  }, [state]);

  const runShop = useCallback(
    async (targetLook: BuildYourLookData) => {
      const token = ++shopRef.current;
      setIsShopping(true);
      try {
        const result = await apiClient.post<BuildLookShopResult>(
          API_ENDPOINTS.buildYourLook.shop,
          {
            audience: state.audience,
            occasion: targetLook.eventName,
            style: state.style ?? "modern",
            budget: budgetToBand(state.budgetInr),
            items: targetLook.items.map((item) => ({
              itemId: item.id,
              name: item.name,
              category: item.category,
              color: item.color || null,
              brand: item.brand || null,
              audience: state.audience,
              style: state.style ?? "modern",
              query: `${item.category} ${item.name} ${item.color}`.trim(),
            })),
          },
          { timeoutMs: 120_000 },
        );
        if (shopRef.current !== token) return;
        setShopResult(result);
      } catch (err) {
        setShopResult(null);
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : "Product search is currently unavailable.",
        );
      } finally {
        setIsShopping(false);
      }
    },
    [state],
  );

  const handleSelectProduct = useCallback(
    (itemId: string, product: Product | null, alternatives: Product[] = []) => {
      setState((prev) => ({
        ...prev,
        items: prev.items.map((i) =>
          i.id === itemId
            ? { ...i, selectedProduct: { product, alternatives } }
            : i,
        ),
      }));
    },
    [],
  );

  const handleReplaceItem = useCallback((itemId: string) => {
    setReplacingItemId(itemId);
    const item = items.find((i) => i.id === itemId);
    if (item && item.selectedProduct.product) {
      handleSelectProduct(item.id, null, item.selectedProduct.alternatives);
    }
  }, [items, handleSelectProduct]);

  const handleTryOnItem = useCallback((item: { name: string }) => {
    toast.info(`Individual try-on for ${item.name} — open the Try-On page from the header.`);
  }, []);

  const handleShopAll = useCallback(() => {
    toast.info("Visit the Products page to browse all verified listings.");
  }, []);

  const handleStartTryOn = useCallback(() => {
    const inputs = buildTryOnItemInputs(state);
    if (inputs.length === 0) {
      toast.error("No renderable garments selected yet.");
      return;
    }
    toast.info("Complete outfit try-on will render below.");
  }, [state]);

  const handleSaveOutfit = useCallback(async () => {
    if (!look) return;
    try {
      await apiClient.post(API_ENDPOINTS.savedOutfits, {
        name: `Complete Outfit - ${state.style} - ${look.eventName}`,
        category: "smart_casual",
        audience: state.audience,
        occasion: look.eventName,
        style: state.style,
        colors: state.colors,
        budget: state.budgetInr ?? null,
        items: items.map((i) => ({
          type: BUILD_LOOK_CATEGORY_TO_ITEM_TYPE[
            i.category as keyof typeof BUILD_LOOK_CATEGORY_TO_ITEM_TYPE
          ],
          name: i.name,
          brand: i.selectedProduct.product?.brand ?? null,
          color: i.color,
          price: i.selectedProduct.product?.price ?? null,
          currency: "INR",
          buyUrl: i.selectedProduct.product?.buyUrl ?? null,
          imageUrl: i.selectedProduct.product?.imageUrl ?? null,
          reason: i.selectedProduct.product ? "Verified product" : "Styling guidance only",
        })),
        totalCost: items.every((i) => i.selectedProduct.product) ? totalCost : null,
        explanation: look.explanation || `AI-curated ${state.style} styling for ${look.eventName}.`,
        source: "build_your_look",
      });
      toast.success("Outfit saved to your collection.");
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Failed to save outfit.");
    }
  }, [look, state, items, totalCost]);

  const handleRegenerate = useCallback(() => {
    setLook(null);
    setShopResult(null);
    setError(null);
  }, []);

  return (
    <div className="relative min-h-full" style={{ background: "#05070e" }}>
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] rounded-full bg-violet-500/10 blur-[120px] animate-haze" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] rounded-full bg-fuchsia-500/10 blur-[120px] animate-haze" style={{ animationDelay: "-11s" }} />
      </div>

      <div className="relative z-10 mx-auto w-full max-w-[1600px] px-4 py-8 sm:px-6 lg:px-8">
        <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
            <Link
              href="/dashboard"
              className="inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to Dashboard
            </Link>
            <h1 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
              Complete Outfit Try-On
            </h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" className="gap-2" onClick={handleRegenerate} disabled={isGenerating || isShopping}>
              <RotateCcw className="h-3.5 w-3.5" />
              Start over
            </Button>
          </div>
        </header>

        {error && (
          <div className="mb-6 rounded-lg border border-rose-400/30 bg-rose-400/5 p-4">
            <div className="flex items-start gap-2">
              <span className="mt-0.5 h-4 w-4 shrink-0 text-rose-400">
                <ScanLine className="h-4 w-4" />
              </span>
              <p className="text-sm text-rose-200">{error}</p>
            </div>
          </div>
        )}

        {!look ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="rounded-full bg-primary/10 p-4 mb-6">
              <ScanLine className="h-8 w-8 text-primary" />
            </div>
            <h2 className="text-2xl font-bold text-white mb-2">Build your complete outfit</h2>
            <p className="text-slate-400 max-w-md mb-8">
              Set your preferences, upload your photo, and we&apos;ll generate a
              complete look with real products you can try on.
            </p>
            <LeftPanel
              state={state}
              onPersonImageChange={(img) =>
                setState((prev) => ({ ...prev, personImage: img }))
              }
              onPreferencesChange={(updates) =>
                setState((prev) => ({ ...prev, ...updates }))
              }
              onRegenerate={handleBuild}
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-3 flex flex-col gap-4">
              <Card className="rounded-2xl border border-white/10 bg-black/40 p-5">
                <LeftPanel
                  state={state}
                  onPersonImageChange={(img) =>
                    setState((prev) => ({ ...prev, personImage: img }))
                  }
                  onPreferencesChange={(updates) =>
                    setState((prev) => ({ ...prev, ...updates }))
                  }
                  onRegenerate={handleBuild}
                />
              </Card>
              <BudgetBar
                state={state}
                onReplaceItem={() =>
                  items.length > 0 ? setReplacingItemId(items[0].id) : null
                }
                onShopAll={handleShopAll}
              />
            </div>

            <div className="lg:col-span-6 flex flex-col gap-4">
              <CenterPanel
                items={toOutfitItems(look)}
                shopResult={shopResult}
                audience={state.audience}
                personImage={state.personImage}
                eventName={look.eventName}
                style={state.style ?? "modern"}
                budget={state.budgetInr ?? null}
                onStartTryOn={handleStartTryOn}
                onSaved={() => {
                  void handleSaveOutfit();
                }}
              />
            </div>

            <div className="lg:col-span-3 flex flex-col gap-4">
              <Card className="rounded-2xl border border-white/10 bg-black/40 p-5">
                <RightPanel
                  items={items}
                  onReplaceItem={handleReplaceItem}
                  onTryOnItem={handleTryOnItem}
                  onShopItem={(product) => {
                    // Shop all - handled by dialog or navigation
                    handleShopAll();
                  }}
                />
              </Card>
              <div className="flex flex-col gap-3">
                <Button type="button" variant="outline" className="w-full gap-2" onClick={handleSaveOutfit} disabled={!look}>
                  <Save className="h-4 w-4" />
                  Save outfit
                </Button>
                <Button type="button" className="w-full gap-2" onClick={handleStartTryOn} disabled={!state.personImage}>
                  <ScanLine className="h-4 w-4" />
                  Try on complete outfit
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
