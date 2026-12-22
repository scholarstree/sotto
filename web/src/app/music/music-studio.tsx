"use client";
import { Blend, Loader2, Music } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { GenerationCard } from "@/components/generation-card";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useEngineStatus } from "@/hooks/use-engine-status";
import { api, formatTime } from "@/lib/client";
import type { HistoryItem, MusicStatus } from "@/lib/types";

// Stable Audio 3 prompts read best as genre, instruments, mood, arrangement, then tempo.
const PRESETS = [
  { label: "Calm explainer", prompt: `Ambient music, soft electric piano chords over warm synth pads, calm and unhurried, sparse arrangement, clean modern production, 80 BPM` },
  { label: "Morning news", prompt: `Corporate music, light pulsing marimba and muted guitar with a steady soft kick, optimistic and focused, tidy arrangement, 105 BPM` },
  { label: "Late-night jazz", prompt: `Jazz trio, brushed drums, upright bass and mellow Rhodes piano, smoky and relaxed, intimate club recording, 72 BPM` },
  { label: "Documentary", prompt: `Cinematic music, slow sustained strings and a soft felt piano motif, thoughtful and spacious, wide stereo, 60 BPM` },
  { label: "Lo-fi study", prompt: `Lo-fi hip hop, laid-back drum loop, warm bass and jazzy electric piano chords, cosy and steady, 78 BPM` },
  { label: "Acoustic story", prompt: `Folk music, fingerpicked acoustic guitar with light upright bass, gentle and hopeful, close-miked and natural, 90 BPM` },
];

function EngineNote({ music }: { music?: MusicStatus }) {
  if (!music) return null;
  if (music.status === "offline")
    return (
      <div className="rounded-2xl border border-dashed p-4 text-sm text-muted-foreground">
        The music engine is not running. Start it with <code className="font-mono text-foreground">./start-music.sh</code>.
      </div>
    );
  if (music.problem) return <div className="rounded-2xl border border-destructive/40 bg-destructive/5 p-4 text-sm">{music.problem}</div>;
  return (
    <div className="rounded-2xl border bg-card p-4 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">
        Stable Audio 3 {music.model} · {music.device === "cpu" ? "CPU" : "GPU"}
      </span>
      <span className="ml-2">{music.loaded ? "Loaded." : "Loads on the first track, then unloads when idle."}</span>
      {music.device === "cpu" && <div className="mt-1">Not enough free GPU memory for the medium model, so the small model will run on the CPU.</div>}
    </div>
  );
}

function MixDialog({ track, onClose, onMixed }: { track: HistoryItem; onClose: () => void; onMixed: (item: HistoryItem) => void }) {
  const [takes, setTakes] = useState<HistoryItem[] | null>(null);
  const [speechId, setSpeechId] = useState("");
  const [levelDb, setLevelDb] = useState(-18);
  const [duck, setDuck] = useState(true);
  const [intro, setIntro] = useState(3);
  const [outro, setOutro] = useState(4);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .history()
      .then((h) => {
        const speech = h.filter((i) => i.mode !== "music" && i.mode !== "mix").slice(0, 60);
        setTakes(speech);
        setSpeechId(speech[0]?.id ?? "");
      })
      .catch(() => setTakes([]));
  }, []);

  const take = takes?.find((t) => t.id === speechId);
  const total = take ? intro + take.duration + outro : 0;

  async function mix() {
    if (!speechId || busy) return;
    setBusy(true);
    try {
      onMixed(await api.mix({ speechId, musicId: track.id, levelDb, duck, intro, outro }));
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Mix under a take</DialogTitle>
          <DialogDescription>Lay this track under a spoken take. The track repeats if the take is longer.</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-5">
          <div className="grid min-w-0 gap-1.5">
            <Label>Spoken take</Label>
            {takes && takes.length === 0 ? (
              <p className="text-sm text-muted-foreground">No spoken takes yet. Generate one in Text to Speech first.</p>
            ) : (
              <Select value={speechId} onValueChange={setSpeechId}>
                <SelectTrigger className="w-full min-w-0 [&>span]:min-w-0"><SelectValue placeholder="Loading…" /></SelectTrigger>
                <SelectContent>
                  {(takes ?? []).map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      <span className="block max-w-[22rem] truncate">
                        {t.voiceName ?? "Voice"} · {formatTime(t.duration)} · {t.text}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="space-y-3">
            <div className="flex justify-between">
              <Label>Music level under the voice</Label>
              <span className="font-mono text-xs">{levelDb} dB</span>
            </div>
            <Slider value={[levelDb]} min={-30} max={-6} step={1} onValueChange={([v]) => setLevelDb(v)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="intro">Music before (s)</Label>
              <Input id="intro" type="number" min={0} max={30} value={intro} onChange={(e) => setIntro(Math.min(Math.max(Number(e.target.value) || 0, 0), 30))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="outro">Music after (s)</Label>
              <Input id="outro" type="number" min={0} max={30} value={outro} onChange={(e) => setOutro(Math.min(Math.max(Number(e.target.value) || 0, 0), 30))} />
            </div>
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="duck">Lower the music while the voice speaks</Label>
              <p className="mt-0.5 text-xs text-muted-foreground">The music plays louder before and after the voice.</p>
            </div>
            <Switch id="duck" checked={duck} onCheckedChange={setDuck} />
          </div>
        </div>
        <DialogFooter>
          {take && <span className="mr-auto self-center text-xs text-muted-foreground">Result: {formatTime(total)}</span>}
          <Button onClick={mix} disabled={!speechId || busy} className="rounded-full bg-brand text-brand-foreground hover:bg-brand-strong">
            {busy ? <Loader2 className="animate-spin" /> : <Blend />}
            {busy ? "Mixing…" : "Mix"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MusicStudio() {
  const status = useEngineStatus();
  const music = status?.music;
  const [prompt, setPrompt] = useState(PRESETS[0].prompt);
  const [duration, setDuration] = useState(30);
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [mixing, setMixing] = useState<HistoryItem | null>(null);

  const maxDuration = Math.min(music?.maxDuration || 120, 180);
  const seconds = Math.min(duration, maxDuration);

  useEffect(() => {
    api.history().then((h) => setItems(h.filter((i) => i.mode === "music" || i.mode === "mix").slice(0, 40))).catch(() => {});
  }, []);

  const tracks = useMemo(() => items.filter((i) => i.mode === "music"), [items]);
  const mixes = useMemo(() => items.filter((i) => i.mode === "mix"), [items]);

  async function generate() {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    try {
      const item = await api.generateMusic({ prompt, duration: seconds });
      setItems((r) => [item, ...r]);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    await api.deleteHistory(id);
    setItems((r) => r.filter((x) => x.id !== id));
  }

  return (
    <div className="min-h-svh">
      <PageHeader title="Instrumental Music" description="Generate an instrumental track from a description, then mix it under a spoken take as a backing track." />
      <div className="grid gap-8 px-6 py-6 lg:grid-cols-[420px_minmax(0,1fr)] lg:px-10">
        <div className="space-y-6">
          <div className="rounded-2xl border bg-card p-5">
            <Label htmlFor="mprompt" className="text-xs uppercase tracking-wider text-muted-foreground">Describe the music</Label>
            <Textarea
              id="mprompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="mt-2 min-h-36 resize-none bg-background"
              placeholder="Genre, instruments, mood, tempo…"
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
            <p className="mt-3 text-[11px] text-muted-foreground">Describe what should be there. The model makes instrumentals and does not sing words.</p>
          </div>

          <div className="space-y-5 rounded-2xl border bg-card p-5">
            <div className="space-y-3">
              <div className="flex justify-between">
                <Label className="text-xs uppercase tracking-wider text-muted-foreground">Length</Label>
                <span className="font-mono text-xs">{formatTime(seconds)}</span>
              </div>
              <Slider value={[seconds]} min={10} max={maxDuration} step={5} onValueChange={([v]) => setDuration(v)} />
            </div>
            <Button onClick={generate} disabled={busy || music?.status === "offline" || !!music?.problem} className="h-11 w-full rounded-full bg-brand text-brand-foreground hover:bg-brand-strong">
              {busy ? <Loader2 className="animate-spin" /> : <Music />}
              {busy ? (music?.loaded ? "Generating…" : "Loading the model…") : "Generate track"}
            </Button>
          </div>

          <EngineNote music={music} />
        </div>

        <div className="space-y-8">
          {mixes.length > 0 && (
            <section>
              <h2 className="mb-3 text-sm font-medium text-muted-foreground">Mixes</h2>
              <div className="space-y-3">
                {mixes.map((item) => <GenerationCard key={item.id} item={item} onDelete={remove} />)}
              </div>
            </section>
          )}
          <section>
            <h2 className="mb-3 text-sm font-medium text-muted-foreground">Tracks</h2>
            <div className="space-y-3">
              {busy && (
                <div className="flex h-[132px] items-center gap-3 rounded-2xl border border-dashed bg-card/60 p-4 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin text-brand" /> Generating track…
                </div>
              )}
              {tracks.map((item) => (
                <GenerationCard
                  key={item.id}
                  item={item}
                  onDelete={remove}
                  actions={
                    <Button size="xs" variant="outline" onClick={() => setMixing(item)}>
                      <Blend /> Mix under a take
                    </Button>
                  }
                />
              ))}
              {!busy && tracks.length === 0 && (
                <div className="rounded-2xl border border-dashed p-12 text-center text-sm text-muted-foreground">
                  Describe the music and press <span className="font-medium text-foreground">Generate track</span> to hear it.
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
      {mixing && <MixDialog track={mixing} onClose={() => setMixing(null)} onMixed={(item) => setItems((r) => [item, ...r])} />}
    </div>
  );
}
