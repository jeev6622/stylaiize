"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Image as ImageIcon, UploadCloud, X, RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  OCCASION_LABELS,
  BuilderOccasion,
  STYLE_LABELS,
  BuilderStyle,
} from "@/lib/complete-outfit-builder";
import type { BuilderState } from "@/lib/complete-outfit-builder";
import type { ShopAudience } from "@stylaiize/shared";
import { motion } from "framer-motion";
import { toast } from "sonner";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

const AUDIENCES: ShopAudience[] = ["men", "women", "unisex"];

export function LeftPanel({
  state,
  onPersonImageChange,
  onPreferencesChange,
  onRegenerate,
}: {
  state: BuilderState;
  onPersonImageChange: (image: string | null) => void;
  onPreferencesChange: (updates: Partial<BuilderState>) => void;
  onRegenerate: () => void;
}) {
  const [isUploading, setIsUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handlePersonFile = useCallback(async (file?: File) => {
    if (!file) return;
    if (!ALLOWED_TYPES.includes(file.type)) {
      toast.error("Unsupported image type. Use JPEG, PNG, or WebP.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast.error("Image must be under 8MB.");
      return;
    }
    setIsUploading(true);
    try {
      const dataUrl = await fileToDataUrl(file);
      onPersonImageChange(dataUrl);
    } catch {
      toast.error("Could not read that image.");
    } finally {
      setIsUploading(false);
    }
  }, [onPersonImageChange]);

  const handleRemovePhoto = useCallback(() => {
    onPersonImageChange(null);
  }, [onPersonImageChange]);

  const handleAudienceChange = (value: ShopAudience) => {
    onPreferencesChange({ audience: value });
  };

  const handleOccasionChange = (value: BuilderOccasion) => {
    onPreferencesChange({ occasion: value });
  };

  const handleStyleChange = (value: BuilderStyle) => {
    onPreferencesChange({ style: value });
  };

  const handleBudgetChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.trim();
    onPreferencesChange({ budgetInr: value ? Number(value) : null });
  };

  const handleColorsChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const colors = e.target.value
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean)
      .slice(0, 8);
    onPreferencesChange({ colors });
  };

  const handleEventNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onPreferencesChange({ eventName: e.target.value });
  };

  const activeClass = "bg-primary text-primary-foreground border-primary shadow-[0_0_20px_rgba(139,92,246,0.35)]";
  const inactiveClass = "bg-white/5 text-muted-foreground border-border hover:bg-white/10 hover:text-foreground";

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">Your photo</h3>
          <Button
            size="sm"
            variant="outline"
            onClick={() => inputRef.current?.click()}
            disabled={isUploading}
          >
            <UploadCloud className="h-3.5 w-3.5" />
            {isUploading ? "Uploading..." : state.personImage ? "Change photo" : "Upload photo"}
          </Button>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => void handlePersonFile(e.target.files?.[0])}
        />
        <div className="relative overflow-hidden rounded-2xl border border-border bg-black/20 aspect-[3/4]">
          {state.personImage ? (
            <>
              <img
                src={state.personImage}
                alt="Your photo"
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                className="absolute right-2 top-2 rounded-full bg-white/10 p-1.5 hover:bg-white/20 transition-colors"
                onClick={handleRemovePhoto}
                aria-label="Remove photo"
              >
                <X className="h-4 w-4" />
              </button>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
              <ImageIcon className="h-8 w-8 text-muted-foreground" />
              <p className="text-xs text-muted-foreground">
                Add a clear full-body photo of yourself.
              </p>
            </div>
          )}
        </div>
        {state.personImage && (
          <p className="text-xs text-slate-500">
            Full-body photos give the best try-on results.
          </p>
        )}
      </div>

      <Separator />

      <div className="flex flex-col gap-2">
        <Label>Occasion</Label>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {Object.entries(OCCASION_LABELS).map(([value, label]) => {
            const active = state.occasion === value;
            return (
              <Button
                key={value}
                type="button"
                role="radio"
                aria-pressed={active}
                className={
                  active ? activeClass : inactiveClass
                }
                onClick={() => handleOccasionChange(value as BuilderOccasion)}
              >
                {label}
              </Button>
            );
          })}
        </div>
      </div>

      <Separator />

      <div className="flex flex-col gap-2">
        <Label>Style</Label>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {Object.entries(STYLE_LABELS).map(([value, label]) => {
            const active = state.style === value;
            return (
              <Button
                key={value}
                type="button"
                role="radio"
                aria-pressed={active}
                className={
                  active ? activeClass : inactiveClass
                }
                onClick={() => handleStyleChange(value as BuilderStyle)}
              >
                {label}
              </Button>
            );
          })}
        </div>
      </div>

      <Separator />

      <div className="flex flex-col gap-2">
        <Label>Who is this for?</Label>
        <div className="flex gap-2">
          {AUDIENCES.map((audience) => {
            const active = state.audience === audience;
            return (
              <Button
                key={audience}
                type="button"
                role="radio"
                aria-pressed={active}
                className={
                  active
                    ? "flex-1 px-3 py-2 text-xs font-medium bg-primary text-primary-foreground border-primary transition-all"
                    : "flex-1 px-3 py-2 text-xs font-medium bg-white/5 text-muted-foreground border-border hover:bg-white/10 transition-all"
                }
                onClick={() => handleAudienceChange(audience)}
              >
                {audience.charAt(0).toUpperCase() + audience.slice(1)}
              </Button>
            );
          })}
        </div>
      </div>

      <Separator />

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <Label>Total budget (INR)</Label>
          <span className="text-xs text-muted-foreground">
            {state.budgetInr === null ? "No limit" : `₹${state.budgetInr.toLocaleString()}`}
          </span>
        </div>
        <Input
          type="number"
          placeholder="e.g. 10000"
          value={state.budgetInr ?? ""}
          onChange={handleBudgetChange}
          className="text-sm"
        />
        <p className="text-xs text-slate-500">
          We will keep your outfit within this budget where possible.
        </p>
      </div>

      <Separator />

      <div className="flex flex-col gap-2">
        <Label>Preferred colours</Label>
        <Input
          placeholder="e.g. Navy, White, Cream"
          value={state.colors.join(", ")}
          onChange={handleColorsChange}
          className="text-sm"
        />
        <p className="text-xs text-slate-500">
          Comma-separated colours for the stylist to match.
        </p>
      </div>

      <Separator />

      <div className="flex flex-col gap-2">
        <Label>Event name</Label>
        <Input
          placeholder="e.g. Friends wedding"
          value={state.eventName}
          onChange={handleEventNameChange}
          className="text-sm"
        />
      </div>

      <div className="mt-auto pt-4">
        <Button
          type="button"
          className="w-full gap-2"
          onClick={onRegenerate}
          disabled={!state.eventName.trim() || !state.audience}
        >
          <RefreshCcw className="h-4 w-4" />
          {state.items.length > 0 ? "Rebuild outfit" : "Build my outfit"}
        </Button>
      </div>
    </section>
  );
}
