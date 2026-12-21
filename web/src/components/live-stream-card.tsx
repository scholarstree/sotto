"use client";
import { Radio, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatTime } from "@/lib/client";
import type { PcmStreamPlayer } from "@/lib/pcm-stream-player";
import { cn } from "@/lib/utils";

/** Live view of a streaming generation: bars grow as audio arrives, the playhead follows playback. */
export function LiveStreamCard({
  player,
  peaks,
  ttfaMs,
  receiving,
  onStop,
}: {
  player: PcmStreamPlayer | null;
  peaks: number[];
  ttfaMs: number | null;
  receiving: boolean;
  onStop: () => void;
}) {
  const [played, setPlayed] = useState(0);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setPlayed(player?.playedSecs ?? 0);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [player]);

  const received = player?.receivedSecs ?? 0;
  // One bar ≈ 0.1 s of audio; show the most recent window.
  const visible = peaks.slice(-120);
  const offset = peaks.length - visible.length;
  const top = Math.max(0.05, ...visible);

  return (
    <div className="rounded-2xl border border-brand/40 bg-card p-4 shadow-[0_0_0_4px_color-mix(in_oklab,var(--brand)_10%,transparent)]">
      <div className="flex items-center gap-2 text-xs">
        <span className="relative flex size-2">
          {receiving && <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand/60" />}
          <span className="relative inline-flex size-2 rounded-full bg-brand" />
        </span>
        <span className="font-medium">{receiving ? (peaks.length ? "Streaming live" : "Waiting for first audio…") : "Finishing playback"}</span>
        {ttfaMs !== null && <span className="text-muted-foreground">· first audio in {(ttfaMs / 1000).toFixed(2)}s</span>}
        <Button variant="outline" size="xs" className="ml-auto" onClick={onStop}>
          <Square className="fill-current" /> Stop
        </Button>
      </div>
      <div className="mt-3 flex h-12 items-center gap-[2px]">
        {visible.length === 0 && <Radio className="mx-auto size-5 animate-pulse text-muted-foreground" />}
        {visible.map((p, i) => (
          <div
            key={offset + i}
            className={cn("w-[3px] shrink-0 rounded-full", (offset + i) * 0.1 < played ? "bg-brand" : "bg-foreground/20")}
            style={{ height: `${Math.max(6, (p / top) * 100)}%` }}
          />
        ))}
      </div>
      <div className="mt-2 flex justify-between font-mono text-[11px] tabular-nums text-muted-foreground">
        <span>{formatTime(played)} played</span>
        <span>{received.toFixed(1)}s received</span>
      </div>
    </div>
  );
}
