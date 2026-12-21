"use client";
import { AudioLines, Dice5, Loader2, Lock, Pin, PinOff, Radio, Square, Thermometer } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { GenerationCard } from "@/components/generation-card";
import { LiveStreamCard } from "@/components/live-stream-card";
import { VoicePicker } from "@/components/voice-picker";
import { VocalEventChips, insertAtCaret } from "@/components/vocal-events";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useVoices } from "@/hooks/use-voices";
import { useEngines } from "@/hooks/use-engines";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, streamGenerate } from "@/lib/client";
import { PcmStreamPlayer } from "@/lib/pcm-stream-player";
import { DEFAULT_DIRECTION, DEFAULT_TEMPERATURE } from "@/lib/defaults";
import type { HistoryItem } from "@/lib/types";

const MAX = 2000;
const SAMPLE = "(clears throat) Welcome to Sotto, a voice studio that runs entirely on your own machine. Type anything you like, pick a voice, and hit generate.";

const DIRECTIONS = [
  { label: "Warm & friendly", text: DEFAULT_DIRECTION },
  { label: "Excited", text: "Excited and energetic, with a fast, bright delivery." },
  { label: "Whisper", text: "Whispering softly and intimately, close to the microphone." },
  { label: "Serious", text: "Speak slowly with a restrained, serious tone." },
  { label: "Sad", text: "Sad and subdued, voice slightly trembling." },
  { label: "Narrator", text: "A calm, measured audiobook narrator with clear articulation." },
];

const VOICE_PROMPTS = [
  { label: "Young woman", text: "A warm, thoughtful young woman with a clear voice and a calm, reflective delivery." },
  { label: "Deep narrator", text: "A deep, resonant middle-aged male narrator with a slow, cinematic delivery." },
  { label: "Upbeat host", text: "An energetic young male podcast host, upbeat and conversational." },
  { label: "Elderly storyteller", text: "A kind elderly woman storyteller, soft and slightly raspy, unhurried." },
];

export function TtsStudio() {
  const params = useSearchParams();
  const { voices, setVoices } = useVoices();
  const [text, setText] = useState(SAMPLE);
  const [voiceId, setVoiceId] = useState<string | null>(params.get("voice"));
  const [instruction, setInstruction] = useState(DEFAULT_DIRECTION);
  const [cfg, setCfg] = useState(2);
  const [temperature, setTemperature] = useState(DEFAULT_TEMPERATURE);
  const [lockSeed, setLockSeed] = useState(false);
  const [seed, setSeed] = useState(42);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [results, setResults] = useState<HistoryItem[]>([]);
  const [latestId, setLatestId] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(true);
  const { engines } = useEngines();
  const [engine, setEngine] = useState<string | undefined>(undefined);
  const [live, setLive] = useState<{ player: PcmStreamPlayer; peaks: number[]; ttfaMs: number | null; receiving: boolean } | null>(null);
  const voice = voices.find((v) => v.id === voiceId) ?? null;
  const taRef = useRef<HTMLTextAreaElement>(null);
  const playerRef = useRef<PcmStreamPlayer | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    api.history("tts").then((h) => setResults(h.slice(0, 20))).catch(() => {});
  }, []);

  useEffect(() => {
    if (!busy) return;
    const t0 = Date.now();
    const t = setInterval(() => setElapsed((Date.now() - t0) / 1000), 100);
    return () => clearInterval(t);
  }, [busy]);


  async function generate() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setElapsed(0);
    const ac = new AbortController();
    abortRef.current = ac;
    const body = {
      text,
      voiceId: voiceId ?? undefined,
      instruction: instruction || undefined,
      cfgScale: cfg,
      // Unlocked: the server falls back to the voice's pinned seed, else a random one.
      seed: lockSeed ? seed : undefined,
      temperature,
      mode: "tts",
      engine,
    };
    try {
      let item;
      if (streaming) {
        // Must be created synchronously inside the click/keypress so audio is allowed to start.
        const player = new PcmStreamPlayer();
        playerRef.current = player;
        const t0 = performance.now();
        const peaks: number[] = [];
        let acc = 0;
        let accMax = 0;
        setLive({ player, peaks: [], ttfaMs: null, receiving: true });
        item = await streamGenerate(
          body,
          (bytes) => {
            const samples = player.push(bytes);
            // One bar per 0.1 s (2400 samples at 24 kHz).
            for (let i = 0; i < samples.length; i++) {
              accMax = Math.max(accMax, Math.abs(samples[i]));
              if (++acc === 2400) {
                peaks.push(accMax);
                acc = 0;
                accMax = 0;
              }
            }
            setLive((l) => (l ? { ...l, peaks: [...peaks] } : l));
          },
          ac.signal,
          () => setLive((l) => (l ? { ...l, ttfaMs: performance.now() - t0 } : l)),
        );
        player.finish();
        setLive((l) => (l ? { ...l, receiving: false } : l));
        setResults((r) => [item!, ...r]);
        setBusy(false);
        await player.ended;
        player.close();
        setLive(null);
        setLatestId(item.id);
      } else {
        item = await api.generate(body, ac.signal);
        setResults((r) => [item!, ...r]);
        setLatestId(item.id);
      }
      if (!lockSeed) setSeed(item.seed);
    } catch (e) {
      playerRef.current?.stop();
      setLive(null);
      if ((e as Error).name !== "AbortError") toast.error((e as Error).message);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  function stopAll() {
    abortRef.current?.abort();
    playerRef.current?.stop();
    setLive(null);
  }

  async function pinSeed(value: number | null) {
    if (!voice) return;
    try {
      const v = await api.updateVoice(voice.id, { seed: value });
      setVoices((vs) => vs.map((x) => (x.id === v.id ? v : x)));
      toast.success(value === null ? `Unpinned seed from ${v.name}` : `Pinned seed ${value} to ${v.name}`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function remove(id: string) {
    await api.deleteHistory(id);
    setResults((r) => r.filter((x) => x.id !== id));
  }

  return (
    <div className="flex min-h-svh flex-col">
      <PageHeader title="Text to Speech" description="Turn any script into lifelike speech. Pick a voice from your library, direct the delivery, and add vocal events inline." />
      <div className="grid flex-1 gap-0 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* Editor + results */}
        <section className="min-w-0 px-6 py-6 lg:px-10">
          <div className="rounded-2xl border bg-card shadow-[0_1px_0_rgba(0,0,0,0.02)]">
            <Textarea
              ref={taRef}
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, MAX))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) generate();
              }}
              placeholder="Start typing here or paste any text you want to turn into lifelike speech…"
              className="min-h-[220px] resize-none border-0 bg-transparent p-5 text-[15px] leading-relaxed shadow-none focus-visible:ring-0 dark:bg-transparent"
            />
            <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3">
              <VocalEventChips onInsert={(tag) => setText((t) => insertAtCaret(taRef.current, t, tag))} />
              <div className="ml-auto flex items-center gap-3">
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {text.length.toLocaleString()} / {MAX.toLocaleString()}
                </span>
                {busy ? (
                  <Button onClick={stopAll} variant="outline" className="h-10 rounded-full px-5">
                    <Square className="fill-current" /> Stop · {elapsed.toFixed(1)}s
                  </Button>
                ) : (
                  <Button onClick={generate} disabled={!text.trim()} className="h-10 rounded-full bg-brand px-5 text-brand-foreground hover:bg-brand-strong">
                    <AudioLines /> Generate speech
                  </Button>
                )}
              </div>
            </div>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Tip: <kbd className="rounded border bg-muted px-1 font-mono">Ctrl</kbd>+<kbd className="rounded border bg-muted px-1 font-mono">Enter</kbd> to generate. English and Chinese are supported.
          </p>

          <div className="mt-8">
            <h2 className="mb-3 text-sm font-medium text-muted-foreground">Generations</h2>
            {live && (
              <div className="mb-3">
                <LiveStreamCard player={live.player} peaks={live.peaks} ttfaMs={live.ttfaMs} receiving={live.receiving} onStop={stopAll} />
              </div>
            )}
            {busy && !live && (
              <div className="mb-3 flex items-center gap-3 rounded-2xl border border-dashed bg-card/60 p-4 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin text-brand" />
                Generating on your GPU… {elapsed.toFixed(1)}s
              </div>
            )}
            <div className="space-y-3">
              {results.map((item) => (
                <GenerationCard key={item.id} item={item} autoPlay={item.id === latestId && !streaming} highlight={item.id === latestId} onDelete={remove} />
              ))}
              {!busy && results.length === 0 && (
                <div className="rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">
                  Your generated audio will appear here.
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Settings */}
        <aside className="border-t bg-card/40 px-6 py-6 lg:border-l lg:border-t-0">
          <div className="space-y-6 lg:sticky lg:top-6">
            <div className="flex items-center justify-between rounded-xl border bg-background p-3">
              <Label htmlFor="stream" className="flex items-center gap-2 text-sm">
                <Radio className="size-4 text-brand" />
                <span>
                  Stream audio
                  <span className="block text-[11px] font-normal text-muted-foreground">Start playback as it generates</span>
                </span>
              </Label>
              <Switch id="stream" checked={streaming} onCheckedChange={setStreaming} />
            </div>
            {engines.length > 1 && (
              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-wider text-muted-foreground">Engine</Label>
                <Select value={engine ?? engines[0].id} onValueChange={setEngine}>
                  <SelectTrigger className="w-full bg-background">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {engines.map((e) => (
                      <SelectItem key={e.id} value={e.id} disabled={e.status !== "ok"}>
                        <span className={`size-2 rounded-full ${e.status === "ok" ? "bg-success" : "bg-destructive"}`} />
                        {e.label}
                        <span className="text-xs text-muted-foreground">{e.detail?.split("·").pop()?.trim()}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-2">
              <Label className="text-xs uppercase tracking-wider text-muted-foreground">Voice</Label>
              <VoicePicker voices={voices} value={voiceId} onChange={setVoiceId} onVoiceChange={(v) => setVoices((vs) => vs.map((x) => (x.id === v.id ? v : x)))} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="instruction" className="text-xs uppercase tracking-wider text-muted-foreground">
                {voiceId ? "Voice direction" : "Voice prompt"}
              </Label>
              <Textarea
                id="instruction"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder={
                  voiceId
                    ? "Steer tone, emotion, pace… e.g. “Say it whispering, as if sharing a secret.”"
                    : "Describe the voice… e.g. “A warm, thoughtful young woman with a calm delivery.”"
                }
                className="min-h-24 resize-none bg-background text-sm"
              />
              <div className="flex flex-wrap gap-1.5">
                {(voiceId ? DIRECTIONS : VOICE_PROMPTS).map((d) => (
                  <button
                    key={d.label}
                    onClick={() => setInstruction(d.text)}
                    className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground transition hover:bg-accent hover:text-foreground"
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label className="text-xs uppercase tracking-wider text-muted-foreground">Strength</Label>
                <span className="font-mono text-xs tabular-nums">{cfg.toFixed(1)}</span>
              </div>
              <Slider value={[cfg]} min={1} max={6} step={0.5} onValueChange={([v]) => setCfg(v)} />
              <div className="flex justify-between text-[11px] text-muted-foreground">
                <span>Natural</span>
                <span>Follow closely</span>
              </div>
              <p className="text-[11px] text-muted-foreground">How strongly the prompt, direction and vocal events are followed. 2 is a good default; go higher if tags don&apos;t fire, lower if it sounds harsh.</p>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground">
                  <Thermometer className="size-3" /> Temperature
                </Label>
                <span className="font-mono text-xs tabular-nums">{temperature.toFixed(2)}</span>
              </div>
              <Slider value={[temperature]} min={0} max={1.5} step={0.05} onValueChange={([v]) => setTemperature(v)} />
              <div className="flex justify-between text-[11px] text-muted-foreground">
                <span>Consistent</span>
                <span>Varied</span>
              </div>
              <p className="text-[11px] text-muted-foreground">0 keeps the delivery steady and predictable; the model&apos;s own default is 0.9. C++ engines only.</p>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label htmlFor="lock" className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground">
                  <Lock className="size-3" /> Lock seed
                </Label>
                <Switch id="lock" checked={lockSeed} onCheckedChange={setLockSeed} />
              </div>
              <div className="flex gap-2">
                <Input
                  type="number"
                  value={seed}
                  disabled={!lockSeed}
                  onChange={(e) => setSeed(Number(e.target.value))}
                  className="bg-background font-mono"
                />
                <Button variant="outline" size="icon" className="size-9" disabled={!lockSeed} onClick={() => setSeed(Math.floor(Math.random() * 2 ** 31))}>
                  <Dice5 />
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">Lock the seed to reproduce a take exactly; unlocked gives a fresh variation each time.</p>
              {voice && (
                <div className="flex items-center gap-2 rounded-lg border bg-background px-3 py-2 text-[11px] text-muted-foreground">
                  <Pin className="size-3 shrink-0 text-brand" />
                  <span className="min-w-0 flex-1">
                    {voice.seed !== undefined ? (
                      <>
                        {voice.name} uses seed <span className="font-mono text-foreground">{voice.seed}</span>
                        {lockSeed ? " when unlocked" : ""}
                      </>
                    ) : (
                      <>No pinned seed for {voice.name}</>
                    )}
                  </span>
                  {voice.seed !== undefined && voice.seed === seed ? (
                    <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => pinSeed(null)}>
                      <PinOff className="size-3" /> Unpin
                    </Button>
                  ) : (
                    <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => pinSeed(seed)}>
                      <Pin className="size-3" /> Pin {seed}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
