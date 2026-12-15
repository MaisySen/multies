/**
 * Curated Media & Workspace Uploads Picker backed by GET /api/forms/v2/media/collections.
 * Used for both per-question media framing and form cover/backdrop selection.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/web/lib/api";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Input } from "@/web/components/ui/input";
import { Skeleton } from "@/web/components/ui/misc";
import { IconCheck, IconImage, IconSearch } from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

export interface MediaAssetItem {
  id: string;
  title: string;
  category: string;
  categoryLabel: string;
  url: string;
  thumbnailUrl: string;
  alt: string;
  tags: string[];
  palette: [string, string, string];
  aspectRatio: "16:9" | "4:3" | "1:1";
  source: "curated" | "workspace";
}

interface MediaCollectionsPayload {
  collections: Array<{
    id: string;
    name: string;
    description: string;
    items: MediaAssetItem[];
  }>;
  items: MediaAssetItem[];
  categories: Array<{ id: string; name: string; count: number }>;
  workspaceUploads: MediaAssetItem[];
}

export function CuratedMediaPickerModal({
  open,
  onClose,
  selectedUrl,
  onPick,
  title = "Choose media",
}: {
  open: boolean;
  onClose: () => void;
  selectedUrl?: string;
  onPick: (asset: { url: string; alt: string }) => void;
  title?: string;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("all");
  const [customUrl, setCustomUrl] = useState("");

  const mediaQuery = useQuery({
    queryKey: ["forms-v2-media-collections", category, query],
    enabled: open,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (query.trim()) qs.set("q", query.trim());
      if (category !== "all") qs.set("category", category);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return api.get<MediaCollectionsPayload>(`/forms/v2/media/collections${suffix}`);
    },
  });

  const categories = mediaQuery.data?.categories ?? [];
  const items = mediaQuery.data?.items ?? [];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="2xl"
      title={title}
      description="Pick from curated studio collections, your workspace uploads, or paste a direct image URL."
      footer={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-4" data-testid="curated-media-picker">
        {/* Search & custom URL bar */}
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-subtle" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search collections (editorial, dark, botanical...)"
              className="h-8.5 pl-8 text-xs"
              data-testid="media-picker-search"
            />
          </div>
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              const clean = customUrl.trim();
              if (!clean) return;
              onPick({ url: clean, alt: "" });
              setCustomUrl("");
              onClose();
            }}
          >
            <Input
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="Or paste image URL (https://...)"
              className="h-8.5 flex-1 text-xs"
            />
            <Button type="submit" size="sm" variant="secondary" disabled={!customUrl.trim()}>
              Use URL
            </Button>
          </form>
        </div>

        {/* Category filter pills */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setCategory("all")}
            className={cn(
              "rounded-full px-3 py-1 text-xs font-medium transition-colors",
              category === "all"
                ? "bg-brand text-brand-fg"
                : "bg-fill text-muted hover:bg-hover hover:text-fg",
            )}
          >
            All collections
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setCategory(cat.id)}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                category === cat.id
                  ? "bg-brand text-brand-fg"
                  : "bg-fill text-muted hover:bg-hover hover:text-fg",
              )}
            >
              {cat.name}
            </button>
          ))}
        </div>

        {/* Visual gallery */}
        {mediaQuery.isPending ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line py-10 text-center text-xs text-muted">
            <IconImage className="mb-2 h-6 w-6 text-subtle" />
            <p>No media matches your filter.</p>
          </div>
        ) : (
          <div className="grid max-h-[380px] grid-cols-2 gap-3 overflow-y-auto pr-1 sm:grid-cols-3">
            {items.map((item) => {
              const isSelected = selectedUrl === item.url;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onPick({ url: item.url, alt: item.alt || item.title });
                    onClose();
                  }}
                  className={cn(
                    "group relative overflow-hidden rounded-xl border text-left transition-all",
                    isSelected
                      ? "border-brand ring-2 ring-brand/25"
                      : "border-line hover:border-line-strong",
                  )}
                  data-testid={`media-asset-${item.id}`}
                >
                  <div className="aspect-video w-full overflow-hidden bg-fill">
                    <img
                      src={item.thumbnailUrl}
                      alt={item.alt}
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 bg-surface px-2.5 py-1.5">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-fg">{item.title}</div>
                      <div className="truncate text-[10.5px] text-muted">{item.categoryLabel}</div>
                    </div>
                    {isSelected && (
                      <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand text-brand-fg">
                        <IconCheck className="h-3 w-3" />
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}
