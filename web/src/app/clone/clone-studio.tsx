"use client";
import { AudioLines, Check, FileAudio, Loader2, Mic, RotateCcw, ShieldCheck, Sparkles, Square, Upload } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AudioPlayer } from "@/components/audio-player";
import { GenerationCard } from "@/components/generation-card";
import { PageHeader } from "@/components/page-header";
import { VoiceMetaFields } from "@/components/save-voice-dialog";
import { VoiceAvatar } from "@/components/voice-avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, formatTime } from "@/lib/client";
import { cn } from "@/lib/utils";
import type { HistoryItem, Voice, VoiceCategory } from "@/lib/types";

const READ_ALOUD =
  "The quick brown fox jumps over the lazy dog. I love long walks on a sunny afternoon, especially when there's a fresh breeze coming off the water.";

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border bg-card p-5">
      <div className="mb-4 flex items-center gap-3">
        <span className={cn("flex size-6 items-center justify-center rounded-full text-xs font-semibold", done ? "bg-success text-white" : "bg-foreground text-background")}>
          {done ? <Check className="size-3.5" /> : n}
        </span>
        <h2 className="font-display font-semibold">{title}</h2>
      </div>
      {children}
    </div>
  );
}

export function CloneStudio() {
  const [sample, setSample] = useState<Blob | null>(null);
  const [sampleUrl, setSampleUrl] = useState<string | null>(null);
  const [sampleName, setSampleName] = useState("");
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const [transcript, setTranscript] = useState("");
  const [transcribing, setTranscribing] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<VoiceCategory>("Conversational");
  const [tags, setTags] = useState("");
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<Voice | null>(null);
  const [testText, setTestText] = useState("(laugh) Okay, this is actually a little bit uncanny. It really does sound just like me!");
  const [testing, setTesting] = useState(false);
  const [tests, setTests] = useState<HistoryItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const recRef = useRef<MediaRecorder | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => { if (sampleUrl) URL.revokeObjectURL(sampleUrl); }, [sampleUrl]);

  useEffect(() => {
    if (!recording) return;
    const t0 = Date.now();
    const t = setInterval(() => {
      const s = (Date.now() - t0) / 1000;
      setRecSecs(s);
      if (s >= 20) recRef.current?.stop();
    }, 100);
    return () => clearInterval(t);
  }, [recording]);

  async function loadSample(blob: Blob, label: string) {
    setSample(blob);
    setSampleName(label);
    setSampleUrl(URL.createObjectURL(blob));
    setCreated(null);
    setTranscript("");
    setTranscribing(true);
    try {
      const r = await api.transcribe(blob);
      setTranscript(r.text);
      if (!r.text) toast.warning("No speech detected — check the recording.");
    } catch (e) {
      toast.error(`Transcription failed: ${(e as Error).message}`);
    } finally {
      setTranscribing(false);
    }
  }

  async function startRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        loadSample(new Blob(chunks, { type: rec.mimeType }), "Microphone recording");
      };
      recRef.current = rec;
      rec.start();
      setRecSecs(0);
      setRecording(true);
    } catch {
      toast.error("Microphone access was denied. Note: browsers only allow the mic on localhost or HTTPS.");
    }
  }

  function onFiles(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    if (!f.type.startsWith("audio/") && !f.type.startsWith("video/")) return toast.error("Please choose an audio file.");
    if (f.size > 50 * 1024 * 1024) return toast.error("File is too large (50 MB max).");
    loadSample(f, f.name);
  }

  async function save() {
    if (!sample) return;
    if (!name.trim()) return toast.error("Give your voice a name.");
    if (!transcript.trim()) return toast.error("A transcript is required.");
    if (!consent) return toast.error("Please confirm you have permission to clone this voice.");
    setSaving(true);
    try {
      const f = new FormData();
      f.set("audio", sample, "sample");
      f.set("name", name);
      f.set("description", description);
      f.set("category", category);
      f.set("tags", tags);
      f.set("source", "clone");
      f.set("refText", transcript);
      f.set("consent", "true");
      const v = await api.createVoice(f);
      setCreated(v);
      toast.success(`“${v.name}” cloned and added to your library`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    if (!created) return;
    setTesting(true);
    try {
      const item = await api.generate({ text: testText, voiceId: created.id, mode: "clone-preview" });
      setTests((t) => [item, ...t]);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setTesting(false);
    }
  }

  function reset() {
    setSample(null);
    setSampleUrl(null);
    setTranscript("");
    setName("");
    setDescription("");
    setTags("");
    setConsent(false);
    setCreated(null);
    setTests([]);
  }

  return (
    <div className="min-h-svh">
      <PageHeader title="Voice Cloning" description="Turn 5–20 seconds of clean, authorised speech into a reusable voice. Breeze preserves timbre, rhythm and style from the sample.">
        {sample && (
          <Button variant="outline" onClick={reset}>
            <RotateCcw /> Start over
          </Button>
        )}
      </PageHeader>

      <div className="mx-auto grid max-w-6xl gap-5 px-6 py-6 lg:grid-cols-2 lg:px-10">
        <div className="space-y-5">
          <Step n={1} title="Add a voice sample" done={!!sample}>
            {!sample ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => { e.preventDefault(); setDragging(false); onFiles(e.dataTransfer.files); }}
                  onClick={() => fileRef.current?.click()}
                  className={cn(
                    "flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition",
                    dragging ? "border-brand bg-brand-soft/40" : "hover:border-foreground/30 hover:bg-muted/50",
                  )}
                >
                  <Upload className="size-6 text-muted-foreground" />
                  <div className="mt-2 text-sm font-medium">Upload audio</div>
                  <div className="text-xs text-muted-foreground">Drop a file or click · wav, mp3, m4a…</div>
                  <input ref={fileRef} type="file" accept="audio/*,video/*" hidden onChange={(e) => onFiles(e.target.files)} />
                </div>
                <button
                  onClick={recording ? () => recRef.current?.stop() : startRecording}
                  className={cn(
                    "flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition",
                    recording ? "border-destructive/60 bg-destructive/5" : "hover:border-foreground/30 hover:bg-muted/50",
                  )}
                >
                  {recording ? (
                    <>
                      <span className="relative flex size-6 items-center justify-center">
                        <span className="absolute inline-flex size-full animate-ping rounded-full bg-destructive/40" />
                        <Square className="relative size-4 fill-destructive text-destructive" />
                      </span>
                      <div className="mt-2 text-sm font-medium">Recording · {formatTime(recSecs)}</div>
                      <div className="text-xs text-muted-foreground">Click to stop (auto-stops at 0:20)</div>
                    </>
                  ) : (
                    <>
                      <Mic className="size-6 text-muted-foreground" />
                      <div className="mt-2 text-sm font-medium">Record with mic</div>
                      <div className="text-xs text-muted-foreground">Read the passage below</div>
                    </>
                  )}
                </button>
                <div className="rounded-xl bg-muted/60 p-4 text-sm leading-relaxed sm:col-span-2">
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Suggested script</div>
                  {READ_ALOUD}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <FileAudio className="size-4" /> <span className="truncate">{sampleName}</span>
                </div>
                {sampleUrl && <AudioPlayer src={sampleUrl} />}
                <p className="text-[11px] text-muted-foreground">Silence is trimmed and loudness normalised on save; audio beyond 20 s is cut.</p>
              </div>
            )}
          </Step>

          <Step n={2} title="Confirm the transcript" done={!!transcript && !transcribing}>
            <div className="relative">
              <Textarea
                value={transcript}
                onChange={(e) => setTranscript(e.target.value)}
                disabled={!sample || transcribing}
                className="min-h-24 resize-none bg-background"
                placeholder={sample ? "" : "Add a sample first — we'll transcribe it automatically."}
              />
              {transcribing && (
                <div className="absolute inset-0 flex items-center justify-center gap-2 rounded-md bg-background/70 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Transcribing locally with Whisper…
                </div>
              )}
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">Breeze needs the <em>exact</em> words spoken in the sample. Fix any mistakes before saving.</p>
          </Step>
        </div>

        <div className="space-y-5">
          {!created ? (
            <Step n={3} title="Name & save">
              <div className={cn(!sample && "pointer-events-none opacity-50")}>
                <VoiceMetaFields {...{ name, setName, description, setDescription, category, setCategory, tags, setTags }} />
                <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-xl border bg-muted/40 p-3 text-sm">
                  <Checkbox checked={consent} onCheckedChange={(c) => setConsent(c === true)} className="mt-0.5" />
                  <span>
                    <span className="flex items-center gap-1.5 font-medium"><ShieldCheck className="size-4 text-brand" /> I have the right to clone this voice</span>
                    <span className="text-xs text-muted-foreground">It&apos;s my own voice, or I have the speaker&apos;s explicit permission. Impersonation and fraud are prohibited.</span>
                  </span>
                </label>
                <Button onClick={save} disabled={saving || !sample || transcribing} className="mt-5 h-11 w-full rounded-full bg-brand text-brand-foreground hover:bg-brand-strong">
                  {saving ? <Loader2 className="animate-spin" /> : <Sparkles />} Clone voice
                </Button>
              </div>
            </Step>
          ) : (
            <div className="rounded-2xl border bg-card p-5">
              <div className="flex items-center gap-3">
                <VoiceAvatar seed={created.id} className="size-12" />
                <div className="flex-1">
                  <div className="font-display text-lg font-semibold">{created.name}</div>
                  <div className="text-xs text-muted-foreground">{created.category} · {created.duration.toFixed(1)}s reference · saved to library</div>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/tts?voice=${created.id}`}><AudioLines /> Use in TTS</Link>
                </Button>
              </div>
              <div className="mt-5 space-y-2">
                <Label className="text-xs uppercase tracking-wider text-muted-foreground">Try your voice</Label>
                <Textarea value={testText} onChange={(e) => setTestText(e.target.value)} className="min-h-20 resize-none bg-background" />
                <Button onClick={test} disabled={testing || !testText.trim()} className="w-full rounded-full">
                  {testing ? <Loader2 className="animate-spin" /> : <AudioLines />} Generate test
                </Button>
              </div>
              <div className="mt-4 space-y-3">
                {tests.map((t, i) => <GenerationCard key={t.id} item={t} autoPlay={i === 0} />)}
              </div>
            </div>
          )}
          <div className="rounded-2xl border border-dashed p-5 text-sm text-muted-foreground">
            <div className="mb-2 font-medium text-foreground">Tips for a great clone</div>
            <ul className="list-disc space-y-1 pl-4">
              <li>One speaker, no music or background noise.</li>
              <li>6–15 seconds of natural, expressive speech works best.</li>
              <li>The clone mirrors the sample&apos;s mood — record in the style you want.</li>
              <li>Use <span className="font-medium text-foreground">Voice direction</span> in Text to Speech to steer emotion and pace later.</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
