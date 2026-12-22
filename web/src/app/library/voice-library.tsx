"use client";
import { AudioLines, Download, Fingerprint, Loader2, MoreHorizontal, Pencil, Plus, Search, Sparkles, Star, Trash2, Wand2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AudioPlayer } from "@/components/audio-player";
import { BookmarkButton, bookmarkedFirst } from "@/components/bookmark-button";
import { PageHeader } from "@/components/page-header";
import { VoiceMetaFields } from "@/components/save-voice-dialog";
import { VoiceAvatar } from "@/components/voice-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { useVoices } from "@/hooks/use-voices";
import { api, voiceAudioUrl } from "@/lib/client";
import { STARTER_VOICES } from "@/lib/starter-voices";
import { cn } from "@/lib/utils";
import { VOICE_CATEGORIES, type Voice, type VoiceCategory } from "@/lib/types";

function EditVoiceDialog({ voice, onClose, onSaved }: { voice: Voice; onClose: () => void; onSaved: (v: Voice) => void }) {
  const [name, setName] = useState(voice.name);
  const [description, setDescription] = useState(voice.description);
  const [category, setCategory] = useState<VoiceCategory>(voice.category);
  const [tags, setTags] = useState(voice.tags.join(", "));
  const [refText, setRefText] = useState(voice.refText);
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      onSaved(await api.updateVoice(voice.id, { name, description, category, refText, tags: tags.split(",").map((t) => t.trim()).filter(Boolean) }));
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-display">Edit voice</DialogTitle>
        </DialogHeader>
        <VoiceMetaFields {...{ name, setName, description, setDescription, category, setCategory, tags, setTags }} />
        <div className="grid gap-1.5">
          <Label>Reference transcript</Label>
          <Textarea value={refText} onChange={(e) => setRefText(e.target.value)} className="min-h-16 resize-none text-xs" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={saving}>{saving && <Loader2 className="animate-spin" />} Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VoiceCard({ voice, onEdit, onDelete, onChange }: { voice: Voice; onEdit: () => void; onDelete: () => void; onChange: (v: Voice) => void }) {
  return (
    <div className="group flex flex-col rounded-3xl border bg-card p-4 transition hover:shadow-md">
      <div className="flex items-start gap-3">
        <VoiceAvatar seed={voice.id} className="size-14" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate font-display text-base font-semibold">{voice.name}</h3>
            {voice.source === "clone" ? (
              <Fingerprint className="size-3.5 shrink-0 text-muted-foreground" aria-label="Cloned" />
            ) : (
              <Wand2 className="size-3.5 shrink-0 text-muted-foreground" aria-label="Designed" />
            )}
          </div>
          <div className="text-xs text-muted-foreground">{voice.category}</div>
        </div>
        <BookmarkButton voice={voice} onChange={onChange} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="More"><MoreHorizontal /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onEdit}><Pencil /> Edit</DropdownMenuItem>
            <DropdownMenuItem asChild><a href={voiceAudioUrl(voice.id, true)} download><Download /> Download sample</a></DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onDelete}><Trash2 /> Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <p className="mt-3 line-clamp-2 min-h-10 text-sm text-muted-foreground">{voice.description || voice.designPrompt || "—"}</p>
      {voice.tags.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {voice.tags.map((t) => <Badge key={t} variant="secondary" className="rounded-full font-normal">{t}</Badge>)}
        </div>
      )}
      <AudioPlayer src={voiceAudioUrl(voice.id)} compact className="mt-4 [&>span]:w-auto" />
      <Button asChild variant="outline" size="sm" className="mt-3 rounded-full">
        <Link href={`/tts?voice=${voice.id}`}><AudioLines /> Use voice</Link>
      </Button>
    </div>
  );
}

export function VoiceLibrary() {
  const { voices, loading, setVoices, refresh } = useVoices();
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<VoiceCategory | "All">("All");
  const [source, setSource] = useState<"all" | "clone" | "design">("all");
  const [onlyBookmarked, setOnlyBookmarked] = useState(false);
  const [editing, setEditing] = useState<Voice | null>(null);
  const [seeding, setSeeding] = useState<{ done: number; total: number } | null>(null);

  const filtered = useMemo(() => {
    const s = q.toLowerCase();
    return bookmarkedFirst(voices).filter(
      (v) =>
        (!onlyBookmarked || v.bookmarked) &&
        (cat === "All" || v.category === cat) &&
        (source === "all" || v.source === source) &&
        (!s || [v.name, v.description, v.designPrompt, ...v.tags].join(" ").toLowerCase().includes(s)),
    );
  }, [voices, q, cat, source, onlyBookmarked]);

  // Categories used by saved voices that are not in the built-in list still get a filter.
  const extraCategories = useMemo(
    () => [...new Set(voices.map((v) => v.category))].filter((c) => !(VOICE_CATEGORIES as readonly string[]).includes(c)).sort(),
    [voices],
  );
  const counts = useMemo(() => {
    const m: Record<string, number> = { All: voices.length };
    for (const v of voices) m[v.category] = (m[v.category] ?? 0) + 1;
    m.bookmarked = voices.filter((v) => v.bookmarked).length;
    return m;
  }, [voices]);

  async function remove(v: Voice) {
    if (!confirm(`Delete “${v.name}”? This cannot be undone.`)) return;
    await api.deleteVoice(v.id);
    setVoices((vs) => vs.filter((x) => x.id !== v.id));
    toast.success(`Deleted ${v.name}`);
  }

  async function seedStarter() {
    const todo = STARTER_VOICES.filter((s) => !voices.some((v) => v.name === s.name));
    setSeeding({ done: 0, total: todo.length });
    for (const [i, s] of todo.entries()) {
      try {
        const take = await api.generate({ text: s.text, instruction: s.prompt, cfgScale: 4, mode: "design" });
        const f = new FormData();
        Object.entries({ name: s.name, description: s.prompt, category: s.category, tags: s.tags, source: "design", language: /[\u4e00-\u9fff]/.test(s.text) ? "zh" : "en", historyId: take.id, refText: s.text, designPrompt: s.prompt }).forEach(([k, v]) => f.set(k, v));
        const v = await api.createVoice(f);
        setVoices((vs) => [v, ...vs]);
      } catch (e) {
        toast.error(`${s.name}: ${(e as Error).message}`);
        break;
      }
      setSeeding({ done: i + 1, total: todo.length });
    }
    setSeeding(null);
    refresh();
  }

  return (
    <div className="min-h-svh">
      <PageHeader title="Voice Library" description="Every voice you've designed or cloned. Preview, organise, and drop any of them straight into Text to Speech.">
        <div className="flex gap-2">
          <Button asChild variant="outline"><Link href="/clone"><Fingerprint /> Clone</Link></Button>
          <Button asChild className="bg-brand text-brand-foreground hover:bg-brand-strong"><Link href="/design"><Plus /> Design a voice</Link></Button>
        </div>
      </PageHeader>

      <div className="px-6 py-6 lg:px-10">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full max-w-xs">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search voices…" className="bg-card pl-9" />
          </div>
          <div className="flex rounded-lg border bg-card p-0.5 text-xs">
            {(["all", "design", "clone"] as const).map((s) => (
              <button key={s} onClick={() => setSource(s)} className={cn("rounded-md px-3 py-1.5 capitalize transition", source === s ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}>
                {s === "all" ? "All" : s === "design" ? "Designed" : "Cloned"}
              </button>
            ))}
          </div>
          <button
            onClick={() => setOnlyBookmarked((b) => !b)}
            aria-pressed={onlyBookmarked}
            className={cn(
              "flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition",
              onlyBookmarked ? "border-foreground bg-foreground text-background" : "bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            <Star className={cn("size-3.5", onlyBookmarked ? "fill-current" : "")} /> Bookmarked
            {counts.bookmarked ? <span className="opacity-60">{counts.bookmarked}</span> : null}
          </button>
        </div>
        <div className="mt-4 flex gap-1.5 overflow-x-auto pb-1">
          {(["All", ...VOICE_CATEGORIES, ...extraCategories] as (VoiceCategory | "All")[]).map((c) => (
            <button
              key={c}
              onClick={() => setCat(c)}
              className={cn(
                "shrink-0 rounded-full border px-3.5 py-1.5 text-sm transition",
                cat === c ? "border-foreground bg-foreground text-background" : "bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {c} {counts[c] ? <span className="ml-1 opacity-60">{counts[c]}</span> : null}
            </button>
          ))}
        </div>

        {seeding && (
          <div className="mt-6 rounded-2xl border bg-card p-4">
            <div className="flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin text-brand" /> Designing starter voices… {seeding.done}/{seeding.total}
            </div>
            <Progress value={(seeding.done / Math.max(seeding.total, 1)) * 100} className="mt-3" />
          </div>
        )}

        {!loading && voices.length === 0 && !seeding ? (
          <div className="mt-10 overflow-hidden rounded-3xl border bg-card">
            <div className="grid gap-6 p-8 md:grid-cols-[1fr_auto] md:items-center">
              <div>
                <h2 className="font-display text-xl font-semibold">Your library is empty</h2>
                <p className="mt-1 max-w-lg text-sm text-muted-foreground">
                  Generate a starter pack of {STARTER_VOICES.length} designed voices across categories (takes about a minute on your GPU), or create your own.
                </p>
                <div className="mt-5 flex flex-wrap gap-2">
                  <Button onClick={seedStarter} className="rounded-full bg-brand text-brand-foreground hover:bg-brand-strong"><Sparkles /> Generate starter voices</Button>
                  <Button asChild variant="outline" className="rounded-full"><Link href="/design"><Wand2 /> Design</Link></Button>
                  <Button asChild variant="outline" className="rounded-full"><Link href="/clone"><Fingerprint /> Clone</Link></Button>
                </div>
              </div>
              <div className="flex -space-x-4">
                {STARTER_VOICES.slice(0, 5).map((s) => <VoiceAvatar key={s.name} seed={s.name + s.prompt} className="size-16 ring-4 ring-card" />)}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {filtered.map((v) => <VoiceCard key={v.id} voice={v} onEdit={() => setEditing(v)} onDelete={() => remove(v)} onChange={(nv) => setVoices((vs) => vs.map((x) => (x.id === nv.id ? nv : x)))} />)}
            {!loading && filtered.length === 0 && voices.length > 0 && (
              <div className="col-span-full rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">No voices match these filters.</div>
            )}
          </div>
        )}
        {voices.length > 0 && voices.length < STARTER_VOICES.length + 2 && !seeding && STARTER_VOICES.some((s) => !voices.some((v) => v.name === s.name)) && (
          <button onClick={seedStarter} className="mt-6 text-sm text-brand underline-offset-2 hover:underline">
            <Sparkles className="mr-1 inline size-3.5" /> Add the starter voice pack
          </button>
        )}
      </div>
      {editing && (
        <EditVoiceDialog voice={editing} onClose={() => setEditing(null)} onSaved={(v) => setVoices((vs) => vs.map((x) => (x.id === v.id ? v : x)))} />
      )}
    </div>
  );
}
