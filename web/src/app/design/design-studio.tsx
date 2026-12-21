"use client";
import { BookmarkPlus, Loader2, Shuffle, Wand2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { GenerationCard } from "@/components/generation-card";
import { PageHeader } from "@/components/page-header";
import { SaveDesignedVoiceDialog } from "@/components/save-voice-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/client";
import type { HistoryItem } from "@/lib/types";

const PRESETS = [
  { label: "Late-night radio host", prompt: "A smooth, low-pitched male radio host in his forties, velvety and intimate, unhurried late-night delivery." },
  { label: "Cheerful barista", prompt: "A bubbly young woman in her early twenties, bright and quick, with a friendly smile in her voice." },
  { label: "Wise old wizard", prompt: "An ancient, gravelly old man, slow and deliberate, with a mysterious, knowing tone." },
  { label: "Documentary narrator", prompt: "A refined British male narrator, warm baritone, calm and authoritative, nature-documentary style." },
  { label: "Anxious teen", prompt: "A nervous teenage boy, slightly breathy, speaking quickly and hesitantly." },
  { label: "Corporate trainer", prompt: "A confident professional woman in her thirties, crisp articulation, encouraging and clear." },
  { label: "Villain", prompt: "A menacing, soft-spoken villain, cold and precise, with a hint of amusement." },
  { label: "Kind grandmother", prompt: "A kind elderly grandmother, soft and slightly raspy, warm and soothing." },
];

const PREVIEW_TEXTS = [
  "Hello! It's so nice to finally meet you. Let me tell you a little bit about myself, and how I sound when I talk.",
  "Every voice tells a story. Mine starts right here, with these very words, spoken just for you.",
  "Good evening, and welcome. Settle in, get comfortable, because tonight we have a lot to talk about.",
];

export function DesignStudio() {
  const [prompt, setPrompt] = useState(PRESETS[0].prompt);
  const [text, setText] = useState(PREVIEW_TEXTS[0]);
  const [cfg, setCfg] = useState(2);
  const [takes, setTakes] = useState(2);
  const [busy, setBusy] = useState(0);
  const [results, setResults] = useState<HistoryItem[]>([]);
  const [saving, setSaving] = useState<HistoryItem | null>(null);

  useEffect(() => {
    api.history("design").then((h) => setResults(h.slice(0, 24))).catch(() => {});
  }, []);

  async function generate() {
    if (!prompt.trim() || !text.trim() || busy) return;
    setBusy(takes);
    // The engine is single-concurrency: render takes sequentially, show each as it lands.
    for (let i = 0; i < takes; i++) {
      try {
        const item = await api.generate({ text, instruction: prompt, cfgScale: cfg, mode: "design" });
        setResults((r) => [item, ...r]);
      } catch (e) {
        toast.error((e as Error).message);
        break;
      } finally {
        setBusy((b) => b - 1);
      }
    }
    setBusy(0);
  }

  async function remove(id: string) {
    await api.deleteHistory(id);
    setResults((r) => r.filter((x) => x.id !== id));
  }

  return (
    <div className="min-h-svh">
      <PageHeader title="Voice Design" description="Create a brand-new voice from a text description — no reference audio needed. Generate a few takes, then save your favourite to the library." />
      <div className="grid gap-8 px-6 py-6 lg:grid-cols-[420px_minmax(0,1fr)] lg:px-10">
        <div className="space-y-6">
          <div className="rounded-2xl border bg-card p-5">
            <Label htmlFor="prompt" className="text-xs uppercase tracking-wider text-muted-foreground">Describe the voice</Label>
            <Textarea
              id="prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="mt-2 min-h-28 resize-none bg-background"
              placeholder="Gender, age, accent, pitch, texture, pace, emotion…"
            />
            <div className="mt-3 flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.label}
                  onClick={() => setPrompt(p.prompt)}
                  className={`rounded-full px-2.5 py-1 text-xs transition ${prompt === p.prompt ? "bg-foreground text-background" : "bg-muted text-muted-foreground hover:bg-accent hover:text-foreground"}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border bg-card p-5">
            <div className="flex items-center justify-between">
              <Label htmlFor="ptext" className="text-xs uppercase tracking-wider text-muted-foreground">Preview text</Label>
              <Button variant="ghost" size="xs" onClick={() => setText(PREVIEW_TEXTS[(PREVIEW_TEXTS.indexOf(text) + 1) % PREVIEW_TEXTS.length])}>
                <Shuffle /> Sample
              </Button>
            </div>
            <Textarea id="ptext" value={text} onChange={(e) => setText(e.target.value)} className="mt-2 min-h-20 resize-none bg-background" />
            <p className="mt-2 text-[11px] text-muted-foreground">A 6–12 second preview makes the best reference when you save the voice.</p>
          </div>

          <div className="space-y-5 rounded-2xl border bg-card p-5">
            <div className="space-y-3">
              <div className="flex justify-between">
                <Label className="text-xs uppercase tracking-wider text-muted-foreground">Prompt adherence</Label>
                <span className="font-mono text-xs">{cfg.toFixed(1)}</span>
              </div>
              <Slider value={[cfg]} min={1} max={6} step={0.5} onValueChange={([v]) => setCfg(v)} />
            </div>
            <div className="space-y-2">
              <Label className="text-xs uppercase tracking-wider text-muted-foreground">Takes</Label>
              <div className="grid grid-cols-3 gap-2">
                {[1, 2, 3].map((n) => (
                  <button key={n} onClick={() => setTakes(n)} className={`rounded-lg border py-1.5 text-sm transition ${takes === n ? "border-foreground bg-foreground text-background" : "hover:bg-muted"}`}>
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <Button onClick={generate} disabled={!!busy} className="h-11 w-full rounded-full bg-brand text-brand-foreground hover:bg-brand-strong">
              {busy ? <Loader2 className="animate-spin" /> : <Wand2 />}
              {busy ? `Designing… ${busy} left` : "Design voice"}
            </Button>
          </div>
        </div>

        <div>
          <h2 className="mb-3 text-sm font-medium text-muted-foreground">Takes</h2>
          <div className="space-y-3">
            {Array.from({ length: busy }).map((_, i) => (
              <div key={i} className="flex h-[132px] items-center gap-3 rounded-2xl border border-dashed bg-card/60 p-4 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin text-brand" /> Rendering take…
              </div>
            ))}
            {results.map((item) => (
              <GenerationCard
                key={item.id}
                item={item}
                onDelete={remove}
                actions={
                  <Button size="xs" variant="outline" onClick={() => setSaving(item)}>
                    <BookmarkPlus /> Save voice
                  </Button>
                }
              />
            ))}
            {!busy && results.length === 0 && (
              <div className="rounded-2xl border border-dashed p-12 text-center text-sm text-muted-foreground">
                Describe a voice and press <span className="font-medium text-foreground">Design voice</span> to hear it.
              </div>
            )}
          </div>
        </div>
      </div>
      {saving && (
        <SaveDesignedVoiceDialog
          open={!!saving}
          onOpenChange={(o) => !o && setSaving(null)}
          historyId={saving.id}
          text={saving.text}
          prompt={saving.instruction}
        />
      )}
    </div>
  );
}
