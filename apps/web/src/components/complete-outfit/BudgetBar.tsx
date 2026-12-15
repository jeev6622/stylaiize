"use client";

import { useMemo } from "react";
import { Wallet, AlertTriangle, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCurrency } from "@/lib/utils";
import { builderIsOverBudget, builderRemainingBudget, builderSavings, builderTotalCost } from "@/lib/complete-outfit-builder";
import type { BuilderState } from "@/lib/complete-outfit-builder";

interface BudgetBarProps {
  state: BuilderState;
  onReplaceItem: () => void;
  onShopAll: () => void;
}

export function BudgetBar({ state, onReplaceItem, onShopAll }: BudgetBarProps) {
  const total = useMemo(() => builderTotalCost(state), [state]);
  const remaining = useMemo(() => builderRemainingBudget(state), [state]);
  const savings = useMemo(() => builderSavings(state), [state]);
  const overBudget = useMemo(() => builderIsOverBudget(state), [state]);

  return (
    <Card className="rounded-2xl border border-white/10 bg-black/40 p-5">
      <CardHeader className="flex flex-row items-center justify-between py-2.5">
        <CardTitle className="text-sm font-semibold">Outfit total</CardTitle>
        <CardDescription className="text-xs text-slate-400">
          Real prices from verified listings
        </CardDescription>
      </CardHeader>
      <CardContent className="py-3">
        <div className="flex items-baseline justify-between gap-2 mb-3">
          <span className="text-2xl font-bold text-foreground">
            {formatCurrency(total)}
          </span>
          {state.budgetInr !== null && (
            <span className={`text-sm font-medium ${overBudget ? "text-rose-400" : "text-emerald-400"}`}>
              {overBudget ? `Over budget by ${formatCurrency(Math.abs(remaining ?? 0))}` : `₹${(remaining ?? 0).toLocaleString()} remaining`}
            </span>
          )}
        </div>
        {savings > 0 && (
          <div className="flex items-center gap-1.5 mb-3">
            <Wallet className="h-4 w-4 text-emerald-400" />
            <span className="text-sm text-emerald-300">
              You save {formatCurrency(savings)} vs original prices
            </span>
          </div>
        )}
        {overBudget && (
          <div className="rounded-lg border border-rose-400/20 bg-rose-400/5 p-2.5 mb-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-rose-400" />
              <span className="text-xs text-rose-200">
                This outfit exceeds your budget. Replace an item with a cheaper
                alternative to bring it back in range.
              </span>
            </div>
          </div>
        )}
      </CardContent>
      <CardFooter className="flex items-center justify-between gap-2 pt-2 border-t border-white/5">
        <Button type="button" variant="outline" size="sm" className="flex-1 gap-2" onClick={onReplaceItem}>
          <ChevronRight className="h-3.5 w-3.5" />
          Replace an item
        </Button>
        <Button type="button" size="sm" className="gap-2" onClick={onShopAll}>
          Shop the look
        </Button>
      </CardFooter>
    </Card>
  );
}
