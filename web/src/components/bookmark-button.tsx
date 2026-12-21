"use client";
import { Star } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/client";
import { cn } from "@/lib/utils";
import type { Voice } from "@/lib/types";

/** Star toggle that bookmarks a voice; calls onChange with the saved voice. */
export function BookmarkButton({ voice, onChange, className }: { voice: Voice; onChange: (v: Voice) => void; className?: string }) {
  async function toggle(e: React.MouseEvent) {
    e.stopPropagation();
    try {
      onChange(await api.updateVoice(voice.id, { bookmarked: !voice.bookmarked }));
    } catch (err) {
      toast.error((err as Error).message);
    }
  }
  return (
    <button
      onClick={toggle}
      aria-label={voice.bookmarked ? "Remove bookmark" : "Bookmark voice"}
      aria-pressed={!!voice.bookmarked}
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-full transition hover:bg-muted",
        voice.bookmarked ? "text-amber-500" : "text-muted-foreground/60 hover:text-foreground",
        className,
      )}
    >
      <Star className={cn("size-4", voice.bookmarked && "fill-current")} />
    </button>
  );
}

/** Bookmarked voices first, otherwise keep the incoming order. */
export function bookmarkedFirst(voices: Voice[]) {
  return [...voices].sort((a, b) => Number(!!b.bookmarked) - Number(!!a.bookmarked));
}
