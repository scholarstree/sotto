"use client";
import { Download, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatTime } from "@/lib/client";
import { cn } from "@/lib/utils";

const BARS = 96;
const peakCache = new Map<string, number[]>();

async function loadPeaks(src: string): Promise<number[]> {
  const cached = peakCache.get(src);
  if (cached) return cached;
  const buf = await (await fetch(src)).arrayBuffer();
  const ctx = new AudioContext();
  try {
    const audio = await ctx.decodeAudioData(buf);
    const data = audio.getChannelData(0);
    const step = Math.max(1, Math.floor(data.length / BARS));
    const peaks: number[] = [];
    for (let i = 0; i < BARS; i++) {
      let max = 0;
      for (let j = i * step; j < Math.min((i + 1) * step, data.length); j++) max = Math.max(max, Math.abs(data[j]));
      peaks.push(max);
    }
    const top = Math.max(...peaks, 0.01);
    const norm = peaks.map((p) => Math.max(0.06, p / top));
    peakCache.set(src, norm);
    return norm;
  } finally {
    ctx.close();
  }
}

// Only one player sounds at a time.
let current: HTMLAudioElement | null = null;

export function AudioPlayer({
  src,
  downloadHref,
  autoPlay,
  compact,
  className,
}: {
  src: string;
  downloadHref?: string;
  autoPlay?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [loaded, setLoaded] = useState<{ src: string; peaks: number[] } | null>(null);
  const peaks = loaded?.src === src ? loaded.peaks : null;
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    let alive = true;
    loadPeaks(src)
      .then((p) => alive && setLoaded({ src, peaks: p }))
      .catch(() => alive && setLoaded({ src, peaks: Array(BARS).fill(0.1) }));
    return () => {
      alive = false;
    };
  }, [src]);

  useEffect(() => {
    const a = audioRef.current;
    if (autoPlay && a) {
      current?.pause();
      current = a;
      a.play().catch(() => {});
    }
  }, [src, autoPlay]);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) {
      if (current && current !== a) current.pause();
      current = a;
      a.play();
    } else a.pause();
  };

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = audioRef.current;
    if (!a || !duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    a.currentTime = ((e.clientX - r.left) / r.width) * duration;
    if (a.paused) toggle();
  };

  const progress = duration ? time / duration : 0;
  // Compact players are often narrow: halve the bar count so bars keep a visible width.
  const raw = peaks ?? Array(BARS).fill(0.12);
  const bars = compact ? raw.filter((_, i) => i % 2 === 0).map((p, i) => Math.max(p, raw[i * 2 + 1] ?? 0)) : raw;

  return (
    <div className={cn("flex items-center gap-3", className)}>
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
      />
      <button
        onClick={toggle}
        className={cn(
          "flex shrink-0 items-center justify-center rounded-full bg-foreground text-background transition hover:scale-105 active:scale-95",
          compact ? "size-8" : "size-10",
        )}
        aria-label={playing ? "Pause" : "Play"}
      >
        {playing ? <Pause className="size-4 fill-current" /> : <Play className="ml-0.5 size-4 fill-current" />}
      </button>
      <div
        onClick={seek}
        className={cn("flex min-w-0 flex-1 cursor-pointer items-center", compact ? "h-7 gap-px" : "h-10 gap-[2px]")}
        role="slider"
        aria-label="Seek"
        aria-valuenow={Math.round(progress * 100)}
      >
        {bars.map((p, i) => (
          <div
            key={i}
            className={cn(
              "min-w-px flex-1 rounded-full transition-colors",
              i / bars.length < progress ? "bg-brand" : "bg-foreground/15",
              !peaks && "animate-pulse",
            )}
            style={{ height: `${p * 100}%` }}
          />
        ))}
      </div>
      <span className="w-[76px] shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
        {formatTime(time)} / {formatTime(duration)}
      </span>
      {downloadHref && (
        <Button asChild variant="ghost" size="icon-sm" aria-label="Download">
          <a href={downloadHref} download>
            <Download />
          </a>
        </Button>
      )}
    </div>
  );
}
