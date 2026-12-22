"use client";
import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { GenerationCard } from "@/components/generation-card";
import { PageHeader } from "@/components/page-header";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/client";
import { cn } from "@/lib/utils";
import type { HistoryItem } from "@/lib/types";

const MODES = [
  { key: "all", label: "All" },
  { key: "tts", label: "Text to Speech" },
  { key: "design", label: "Voice Design" },
  { key: "clone-preview", label: "Clone tests" },
  { key: "compare", label: "Model compare" },
  { key: "music", label: "Instrumental Music" },
  { key: "mix", label: "Mixes" },
  { key: "script", label: "Scripts" },
] as const;

export function HistoryView() {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [mode, setMode] = useState<(typeof MODES)[number]["key"]>("all");
  const [q, setQ] = useState("");

  useEffect(() => {
    api.history().then(setItems).catch(() => setItems([]));
  }, []);

  const filtered = useMemo(
    () => (items ?? []).filter((i) => (mode === "all" || i.mode === mode) && (!q || [i.text, i.instruction, i.voiceName].join(" ").toLowerCase().includes(q.toLowerCase()))),
    [items, mode, q],
  );
  const totalSecs = (items ?? []).reduce((s, i) => s + i.duration, 0);

  async function remove(id: string) {
    await api.deleteHistory(id);
    setItems((xs) => xs?.filter((x) => x.id !== id) ?? null);
  }

  return (
    <div className="min-h-svh">
      <PageHeader title="History" description="Every take you've generated, stored locally in ./data/history.">
        {items && (
          <div className="flex gap-6 text-sm">
            <div><div className="font-display text-xl font-semibold tabular-nums">{items.length}</div><div className="text-xs text-muted-foreground">generations</div></div>
            <div><div className="font-display text-xl font-semibold tabular-nums">{(totalSecs / 60).toFixed(1)}</div><div className="text-xs text-muted-foreground">minutes of audio</div></div>
          </div>
        )}
      </PageHeader>
      <div className="mx-auto max-w-4xl px-6 py-6 lg:px-10">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full max-w-xs">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search text…" className="bg-card pl-9" />
          </div>
          <div className="flex flex-wrap rounded-lg border bg-card p-0.5 text-xs">
            {MODES.map((m) => (
              <button key={m.key} onClick={() => setMode(m.key)} className={cn("rounded-md px-3 py-1.5 transition", mode === m.key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}>
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-5 space-y-3">
          {filtered.map((i) => <GenerationCard key={i.id} item={i} onDelete={remove} />)}
          {items && filtered.length === 0 && <div className="rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">Nothing here yet.</div>}
        </div>
      </div>
    </div>
  );
}
