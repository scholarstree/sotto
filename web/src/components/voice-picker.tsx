"use client";
import { Check, ChevronsUpDown, Library, Search, Sparkles, Star } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AudioPlayer } from "@/components/audio-player";
import { BookmarkButton, bookmarkedFirst } from "@/components/bookmark-button";
import { VoiceAvatar } from "@/components/voice-avatar";
import { voiceAudioUrl } from "@/lib/client";
import { cn } from "@/lib/utils";
import type { Voice } from "@/lib/types";

export function VoicePicker({
  voices,
  value,
  onChange,
  onVoiceChange,
}: {
  voices: Voice[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** Called after a voice is edited in place (e.g. bookmarked). */
  onVoiceChange?: (v: Voice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const selected = voices.find((v) => v.id === value) ?? null;
  const filtered = useMemo(() => {
    const s = q.toLowerCase();
    return bookmarkedFirst(voices).filter((v) => !s || [v.name, v.description, v.category, ...v.tags].join(" ").toLowerCase().includes(s));
  }, [voices, q]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button className="flex w-full items-center gap-3 rounded-xl border border-border bg-background p-2.5 text-left transition hover:border-foreground/25">
          {selected ? (
            <VoiceAvatar seed={selected.id} className="size-9" />
          ) : (
            <div className="flex size-9 items-center justify-center rounded-full bg-brand-soft text-brand">
              <Sparkles className="size-4" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{selected ? selected.name : "No reference voice"}</div>
            <div className="truncate text-xs text-muted-foreground">
              {selected ? `${selected.category} · ${selected.source === "clone" ? "Cloned" : "Designed"}` : "Describe the voice with a prompt"}
            </div>
          </div>
          <ChevronsUpDown className="size-4 text-muted-foreground" />
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-xl gap-3 p-0 sm:max-w-xl">
        <DialogHeader className="px-5 pt-5">
          <DialogTitle className="font-display">Choose a voice</DialogTitle>
        </DialogHeader>
        <div className="relative px-5">
          <Search className="absolute left-8 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search voices, tags, categories…" className="pl-9" />
        </div>
        <div className="max-h-[60vh] overflow-y-auto px-3 pb-3">
          <button
            onClick={() => {
              onChange(null);
              setOpen(false);
            }}
            className={cn("flex w-full items-center gap-3 rounded-xl p-2.5 text-left hover:bg-muted", !value && "bg-muted")}
          >
            <div className="flex size-10 items-center justify-center rounded-full bg-brand-soft text-brand">
              <Sparkles className="size-4" />
            </div>
            <div className="flex-1">
              <div className="text-sm font-medium">No reference voice</div>
              <div className="text-xs text-muted-foreground">Use a text prompt to describe the voice (Voice Design mode)</div>
            </div>
            {!value && <Check className="size-4 text-brand" />}
          </button>
          {filtered.map((v) => (
            <div
              key={v.id}
              className={cn("group flex items-center gap-3 rounded-xl p-2.5 hover:bg-muted", value === v.id && "bg-muted")}
            >
              <button
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
                onClick={() => {
                  onChange(v.id);
                  setOpen(false);
                }}
              >
                <VoiceAvatar seed={v.id} className="size-10" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    {v.bookmarked && !onVoiceChange && <Star className="size-3.5 fill-current text-amber-500" />}
                    {v.name}
                    {value === v.id && <Check className="size-4 text-brand" />}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">{v.description || v.category}</div>
                </div>
              </button>
              {onVoiceChange && <BookmarkButton voice={v} onChange={onVoiceChange} />}
              <AudioPlayer src={voiceAudioUrl(v.id)} compact className="w-56 shrink-0 [&>span]:hidden" />
            </div>
          ))}
          {voices.length === 0 && (
            <div className="m-2 rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">
              <Library className="mx-auto mb-2 size-5" />
              Your library is empty. <Link href="/design" className="text-brand underline-offset-2 hover:underline">Design</Link> or{" "}
              <Link href="/clone" className="text-brand underline-offset-2 hover:underline">clone</Link> a voice to reuse it here.
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
