"use client";
import { Clock3, Dice5, Gauge, Music, Trash2 } from "lucide-react";
import { AudioPlayer } from "@/components/audio-player";
import { VoiceAvatar } from "@/components/voice-avatar";
import { Button } from "@/components/ui/button";
import { historyAudioUrl, timeAgo } from "@/lib/client";
import { cn } from "@/lib/utils";
import type { HistoryItem } from "@/lib/types";

export function GenerationCard({
  item,
  autoPlay,
  onDelete,
  actions,
  className,
  highlight,
}: {
  item: HistoryItem;
  autoPlay?: boolean;
  onDelete?: (id: string) => void;
  actions?: React.ReactNode;
  className?: string;
  highlight?: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-2xl border bg-card p-4 transition",
        highlight && "border-brand/40 shadow-[0_0_0_4px_color-mix(in_oklab,var(--brand)_10%,transparent)]",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        {item.mode === "music" ? (
          <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand">
            <Music className="size-4" />
          </div>
        ) : (
          <VoiceAvatar seed={item.voiceId ?? item.instruction ?? item.id} className="mt-0.5 size-8" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{item.mode === "music" ? "Music track" : (item.voiceName ?? (item.instruction ? "Prompted voice" : "Default voice"))}</span>
            <span>·</span>
            <span>{timeAgo(item.createdAt)}</span>
            {item.engineLabel && (
              <>
                <span>·</span>
                <span className="rounded bg-muted px-1.5 py-px text-[10px] font-medium">{item.engineLabel}</span>
              </>
            )}
          </div>
          <p className="mt-1 line-clamp-2 text-sm">{item.text}</p>
          {item.instruction && <p className="mt-1 line-clamp-1 text-xs italic text-muted-foreground">“{item.instruction}”</p>}
          {item.mix && (
            <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
              <Music className="mr-1 inline size-3" />
              {item.mix.musicPrompt}
            </p>
          )}
        </div>
        {onDelete && (
          <Button variant="ghost" size="icon-sm" onClick={() => onDelete(item.id)} aria-label="Delete">
            <Trash2 />
          </Button>
        )}
      </div>
      <AudioPlayer src={historyAudioUrl(item.id)} downloadHref={historyAudioUrl(item.id, true)} autoPlay={autoPlay} className="mt-3" />
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1"><Clock3 className="size-3" />{(item.elapsedMs / 1000).toFixed(1)}s to render</span>
        {item.mode !== "mix" && <span className="flex items-center gap-1"><Gauge className="size-3" />{(item.elapsedMs / 1000 / Math.max(item.duration, 0.1)).toFixed(2)} RTF</span>}
        {item.mode !== "mix" && <span className="flex items-center gap-1"><Dice5 className="size-3" />seed {item.seed}</span>}
        {item.mix ? (
          <span>music {item.mix.levelDb} dB{item.mix.duck ? ", ducked" : ""}</span>
        ) : (
          item.mode !== "music" && <span>cfg {item.cfgScale}</span>
        )}
        {actions && <div className="ml-auto flex gap-2">{actions}</div>}
      </div>
    </div>
  );
}
