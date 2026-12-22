"use client";
import { Check, Dice5, EyeOff, GitCompareArrows, Loader2, Play, RotateCcw, Square, Trophy } from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { AudioPlayer } from "@/components/audio-player";
import { PageHeader } from "@/components/page-header";
import { VocalEventChips, insertAtCaret } from "@/components/vocal-events";
import { VoicePicker } from "@/components/voice-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useEngines } from "@/hooks/use-engines";
import { useVoices } from "@/hooks/use-voices";
import { api, historyAudioUrl } from "@/lib/client";
import { cn } from "@/lib/utils";
import { DEFAULT_DIRECTION } from "@/lib/defaults";
import type { HistoryItem } from "@/lib/types";

const SAMPLE =
  "The lighthouse had stood empty for forty years when the new keeper arrived. She climbed the stairs slowly, lit the lamp, and watched its beam sweep out across the dark water.";

type Take = { status: "pending" | "running" | "done" | "error"; item?: HistoryItem; error?: string };
interface Round {
  id: string;
  text: string;
  voiceName: string;
  instruction: string;
  seed: number;
  cfg: number;
  blind: boolean;
  fair: boolean;
  /** Engine ids in display order (shuffled when blind). */
  order: string[];
  labels: Record<string, string>;
  takes: Record<string, Take>;
  picked?: string;
}

// Per-browser tally of blind-test picks, kept in localStorage.
const WINS_KEY = "bb-compare-wins";
const WINS_EVENT = "bb-compare-wins";
const readWinsRaw = () => {
  try {
    return localStorage.getItem(WINS_KEY) ?? "{}";
  } catch {
    return "{}";
  }
};
const writeWins = (wins: Record<string, number> | null) => {
  try {
    if (wins) localStorage.setItem(WINS_KEY, JSON.stringify(wins));
    else localStorage.removeItem(WINS_KEY);
  } catch {}
  window.dispatchEvent(new Event(WINS_EVENT));
};
const subscribeWins = (cb: () => void) => {
  window.addEventListener(WINS_EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(WINS_EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};

const shuffle = <T,>(a: T[]) => {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
};

export function BenchmarkStudio() {
  const { voices } = useVoices();
  const { engines, loaded } = useEngines();
  const [text, setText] = useState(SAMPLE);
  const [voiceId, setVoiceId] = useState<string | null>(null);
  const [instruction, setInstruction] = useState(DEFAULT_DIRECTION);
  const [cfg, setCfg] = useState(2);
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 1e6));
  const [selected, setSelected] = useState<string[] | null>(null);
  const [blind, setBlind] = useState(false);
  const [fair, setFair] = useState(true);
  const [rounds, setRounds] = useState<Round[]>([]);
  const [busy, setBusy] = useState(false);
  const winsRaw = useSyncExternalStore(subscribeWins, readWinsRaw, () => "{}");
  const wins = JSON.parse(winsRaw) as Record<string, number>;
  const [playingAll, setPlayingAll] = useState<string | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const chainRef = useRef<HTMLAudioElement | null>(null);

  const online = engines.filter((e) => e.status === "ok").map((e) => e.id);
  const active = (selected ?? online).filter((id) => online.includes(id));
  const labelOf = (id: string) => engines.find((e) => e.id === id)?.label ?? id;
  const hasInstruction = instruction.trim().length > 0;

  function updateTake(roundId: string, engineId: string, take: Take) {
    setRounds((rs) => rs.map((r) => (r.id === roundId ? { ...r, takes: { ...r.takes, [engineId]: take } } : r)));
  }

  async function compare() {
    if (!text.trim() || busy || active.length < 1) return;
    const order = blind ? shuffle(active) : active;
    const round: Round = {
      id: crypto.randomUUID(),
      text,
      voiceName: voices.find((v) => v.id === voiceId)?.name ?? (hasInstruction ? "Prompted voice" : "Default voice"),
      instruction,
      seed,
      cfg,
      blind,
      fair,
      order,
      labels: Object.fromEntries(order.map((id, i) => [id, blind ? `Sample ${String.fromCharCode(65 + i)}` : labelOf(id)])),
      takes: Object.fromEntries(order.map((id) => [id, { status: "pending" } as Take])),
    };
    setRounds((rs) => [round, ...rs]);
    setBusy(true);
    const run = async (engine: string) => {
      updateTake(round.id, engine, { status: "running" });
      try {
        const item = await api.generate({
          text,
          voiceId: voiceId ?? undefined,
          instruction: instruction || undefined,
          cfgScale: round.cfg,
          seed,
          mode: "compare",
          engine,
        });
        updateTake(round.id, engine, { status: "done", item });
      } catch (e) {
        updateTake(round.id, engine, { status: "error", error: (e as Error).message });
      }
    };
    // Fair timing renders one engine at a time so they don't compete for the GPU.
    if (fair) for (const id of order) await run(id);
    else await Promise.all(order.map(run));
    setBusy(false);
  }

  function pick(round: Round, engineId: string) {
    if (round.picked) return;
    setRounds((rs) => rs.map((r) => (r.id === round.id ? { ...r, picked: engineId } : r)));
    writeWins({ ...wins, [engineId]: (wins[engineId] ?? 0) + 1 });
    if (round.blind) toast.success(`You picked ${labelOf(engineId)}`);
  }

  function stopChain() {
    chainRef.current?.pause();
    chainRef.current = null;
    setPlayingAll(null);
  }

  function playAll(round: Round) {
    stopChain();
    const ids = round.order.filter((id) => round.takes[id].item);
    let i = 0;
    const next = () => {
      if (i >= ids.length) return stopChain();
      const audio = new Audio(historyAudioUrl(round.takes[ids[i]].item!.id));
      chainRef.current = audio;
      setPlayingAll(`${round.id}:${ids[i]}`);
      i++;
      audio.onended = () => setTimeout(next, 450);
      audio.play().catch(stopChain);
    };
    next();
  }

  const totalWins = Object.values(wins).reduce((a, b) => a + b, 0);

  return (
    <div className="min-h-svh">
      <PageHeader
        title="Compare Speech Models"
        description="Render the same line, voice and seed on every running engine and listen side by side. Turn on blind mode to pick a favourite before the names are revealed."
      >
        {totalWins > 0 && (
          <div className="flex items-center gap-3 rounded-xl border bg-card px-3 py-2 text-xs">
            <Trophy className="size-4 text-brand" />
            {engines.map((e) => (
              <span key={e.id}>
                <span className="text-muted-foreground">{e.label}</span> <span className="font-mono font-semibold">{wins[e.id] ?? 0}</span>
              </span>
            ))}
            <button
              className="text-muted-foreground hover:text-foreground"
              aria-label="Reset tally"
              onClick={() => writeWins(null)}
            >
              <RotateCcw className="size-3.5" />
            </button>
          </div>
        )}
      </PageHeader>

      <div className="grid gap-6 px-6 py-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:px-10">
        <div className="space-y-6">
          <div className="rounded-2xl border bg-card">
            <Textarea
              ref={taRef}
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, 2000))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) compare();
              }}
              className="min-h-[130px] resize-none border-0 bg-transparent p-5 text-[15px] leading-relaxed shadow-none focus-visible:ring-0 dark:bg-transparent"
            />
            <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3">
              <VocalEventChips onInsert={(tag) => setText((t) => insertAtCaret(taRef.current, t, tag))} />
              <Button
                onClick={compare}
                disabled={busy || !text.trim() || active.length === 0}
                className="ml-auto h-10 rounded-full bg-brand px-5 text-brand-foreground hover:bg-brand-strong"
              >
                {busy ? <Loader2 className="animate-spin" /> : <GitCompareArrows />}
                Compare on {active.length} engine{active.length === 1 ? "" : "s"}
              </Button>
            </div>
          </div>

          {rounds.length === 0 && (
            <div className="rounded-2xl border border-dashed p-12 text-center text-sm text-muted-foreground">
              Results appear here as columns, one per engine, all with the same seed.
            </div>
          )}

          {rounds.map((round) => {
            const revealed = !round.blind || !!round.picked;
            const done = round.order.every((id) => round.takes[id].status === "done" || round.takes[id].status === "error");
            return (
              <section key={round.id} className="rounded-2xl border bg-card/60 p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm">{round.text}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {round.voiceName} · seed {round.seed} · cfg {round.cfg}
                      {round.instruction && <> · “{round.instruction}”</>}
                      {round.blind && <> · <EyeOff className="inline size-3" /> blind</>}
                      {round.fair ? " · sequential timing" : " · parallel (timings contend for GPU)"}
                    </p>
                  </div>
                  {done && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => (playingAll?.startsWith(round.id) ? stopChain() : playAll(round))}
                    >
                      {playingAll?.startsWith(round.id) ? <Square className="fill-current" /> : <Play className="fill-current" />}
                      {playingAll?.startsWith(round.id) ? "Stop" : "Play all in order"}
                    </Button>
                  )}
                </div>
                <div className="mt-4 grid gap-3" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(210px, 1fr))` }}>
                  {round.order.map((id) => {
                    const take = round.takes[id];
                    const item = take.item;
                    const isPick = round.picked === id;
                    const nowPlaying = playingAll === `${round.id}:${id}`;
                    return (
                      <div
                        key={id}
                        className={cn(
                          "flex flex-col rounded-xl border bg-card p-3 transition",
                          isPick && "border-brand shadow-[0_0_0_3px_color-mix(in_oklab,var(--brand)_15%,transparent)]",
                          nowPlaying && "border-foreground/40",
                        )}
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-display text-sm font-semibold">{round.labels[id]}</span>
                          {round.blind && revealed && <span className="text-xs text-muted-foreground">= {labelOf(id)}</span>}
                          <span className="ml-auto flex items-center gap-1.5">
                            {item && <span className="font-mono text-xs tabular-nums text-muted-foreground">{item.duration.toFixed(1)}s</span>}
                            {isPick && <Trophy className="size-4 text-brand" />}
                          </span>
                        </div>
                        {revealed && <div className="text-[11px] text-muted-foreground">{engines.find((e) => e.id === id)?.detail}</div>}

                        <div className="mt-3 flex min-h-10 flex-1 items-center">
                          {take.status === "done" && item ? (
                            <AudioPlayer src={historyAudioUrl(item.id)} downloadHref={historyAudioUrl(item.id, true)} compact className="w-full [&>span]:hidden" />
                          ) : take.status === "error" ? (
                            <p className="text-xs text-destructive">{take.error}</p>
                          ) : (
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              {take.status === "running" ? <Loader2 className="size-3.5 animate-spin text-brand" /> : <span className="size-3.5" />}
                              {take.status === "running" ? "Rendering…" : "Queued"}
                            </div>
                          )}
                        </div>

                        {item && (
                          <div className="mt-3 grid grid-cols-3 gap-1 text-center">
                            {[
                              ["First audio", `${(item.ttfaMs / 1000).toFixed(2)}s`],
                              ["Render", `${(item.elapsedMs / 1000).toFixed(1)}s`],
                              ["RTF", (item.elapsedMs / 1000 / Math.max(item.duration, 0.1)).toFixed(2)],
                            ].map(([k, v]) => (
                              <div key={k} className="rounded-md bg-muted/70 px-1 py-1.5">
                                <div className="font-mono text-xs font-semibold tabular-nums">{v}</div>
                                <div className="text-[10px] text-muted-foreground">{k}</div>
                              </div>
                            ))}
                          </div>
                        )}
                        {done && item && !round.picked && (
                          <Button size="xs" variant="outline" className="mt-3" onClick={() => pick(round, id)}>
                            <Check /> {round.blind ? "I prefer this one" : "Best"}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>

        <aside className="space-y-6">
          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wider text-muted-foreground">Engines</Label>
            <div className="space-y-1.5">
              {!loaded && <div className="text-xs text-muted-foreground">Checking engines…</div>}
              {engines.map((e) => {
                const on = active.includes(e.id);
                const ok = e.status === "ok";
                return (
                  <button
                    key={e.id}
                    disabled={!ok}
                    onClick={() => setSelected((s) => {
                      const cur = (s ?? online).filter((x) => online.includes(x));
                      return cur.includes(e.id) ? cur.filter((x) => x !== e.id) : [...cur, e.id];
                    })}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl border bg-background p-2.5 text-left transition",
                      on && ok ? "border-foreground/30" : "opacity-60",
                      !ok && "cursor-not-allowed",
                    )}
                  >
                    <span className={cn("flex size-4 items-center justify-center rounded border", on && ok && "border-brand bg-brand text-brand-foreground")}>
                      {on && ok && <Check className="size-3" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        <span className={cn("size-1.5 rounded-full", ok ? "bg-success" : "bg-destructive")} />
                        {e.label}
                      </span>
                      <span className="block truncate text-[11px] text-muted-foreground">{ok ? e.detail : `offline · ${e.url}`}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {engines.some((e) => e.status !== "ok") && (
              <p className="text-[11px] text-muted-foreground">Start missing engines with <code className="font-mono">./start-compare.sh</code></p>
            )}
          </div>

          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wider text-muted-foreground">Voice</Label>
            <VoicePicker voices={voices} value={voiceId} onChange={setVoiceId} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="cinstr" className="text-xs uppercase tracking-wider text-muted-foreground">
              {voiceId ? "Voice direction" : "Voice prompt"} <span className="normal-case tracking-normal">(optional)</span>
            </Label>
            <Textarea
              id="cinstr"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              className="min-h-20 resize-none bg-background text-sm"
              placeholder={voiceId ? "e.g. Lower and more confidential, quietly amused." : "e.g. Female, 40s, British RP. Calm, wry mentor."}
            />
            <div className="space-y-2 pt-1">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>Strength</span>
                <span className="font-mono">{cfg.toFixed(1)}</span>
              </div>
              <Slider value={[cfg]} min={1} max={6} step={0.5} onValueChange={([v]) => setCfg(v)} />
            </div>
          </div>

          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wider text-muted-foreground">Seed (shared by all engines)</Label>
            <div className="flex gap-2">
              <Input type="number" value={seed} onChange={(e) => setSeed(Number(e.target.value))} className="bg-background font-mono" />
              <Button variant="outline" size="icon" className="size-9" onClick={() => setSeed(Math.floor(Math.random() * 1e6))}>
                <Dice5 />
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">Engines sample differently, so the same seed won&apos;t give identical takes — it keeps each engine reproducible.</p>
          </div>

          <div className="space-y-3 rounded-xl border bg-background p-3">
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>
                Blind mode
                <span className="block text-[11px] text-muted-foreground">Shuffle as Sample A/B/C, reveal after you pick</span>
              </span>
              <Switch checked={blind} onCheckedChange={setBlind} />
            </label>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>
                Fair timing
                <span className="block text-[11px] text-muted-foreground">Render one engine at a time so speeds are comparable</span>
              </span>
              <Switch checked={fair} onCheckedChange={setFair} />
            </label>
          </div>
        </aside>
      </div>
    </div>
  );
}
