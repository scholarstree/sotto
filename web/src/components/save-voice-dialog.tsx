"use client";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/client";
import { VOICE_CATEGORIES, type Voice, type VoiceCategory } from "@/lib/types";

/** Shared "name / describe / categorise" form used when saving a designed or cloned voice. */
export function VoiceMetaFields({
  name, setName, description, setDescription, category, setCategory, tags, setTags,
}: {
  name: string; setName: (v: string) => void;
  description: string; setDescription: (v: string) => void;
  category: VoiceCategory; setCategory: (v: VoiceCategory) => void;
  tags: string; setTags: (v: string) => void;
}) {
  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor="vname">Name</Label>
        <Input id="vname" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Aurora" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="vdesc">Description</Label>
        <Textarea id="vdesc" value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-16 resize-none" placeholder="Warm, mid-30s, calm narrator" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label>Category</Label>
          <Select value={category} onValueChange={(v) => setCategory(v as VoiceCategory)}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {VOICE_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="vtags">Tags</Label>
          <Input id="vtags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="warm, female, calm" />
        </div>
      </div>
    </div>
  );
}

export function SaveDesignedVoiceDialog({
  open, onOpenChange, historyId, text, prompt, onSaved,
}: {
  open: boolean; onOpenChange: (o: boolean) => void;
  historyId: string; text: string; prompt?: string;
  onSaved?: (v: Voice) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState(prompt ?? "");
  const [category, setCategory] = useState<VoiceCategory>("Conversational");
  const [tags, setTags] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!name.trim()) return toast.error("Give your voice a name.");
    setSaving(true);
    try {
      const f = new FormData();
      f.set("name", name);
      f.set("description", description);
      f.set("category", category);
      f.set("tags", tags);
      f.set("source", "design");
      f.set("historyId", historyId);
      // The generated take's own text is the exact transcript of its audio.
      f.set("refText", text.replace(/\([^)]*\)|\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim());
      if (prompt) f.set("designPrompt", prompt);
      const v = await api.createVoice(f);
      toast.success(`“${v.name}” added to your library`);
      onSaved?.(v);
      onOpenChange(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-display">Save to Voice Library</DialogTitle>
          <DialogDescription>This take becomes the reference for the voice, so it will sound consistent everywhere you use it.</DialogDescription>
        </DialogHeader>
        <VoiceMetaFields {...{ name, setName, description, setDescription, category, setCategory, tags, setTags }} />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={saving} className="bg-brand text-brand-foreground hover:bg-brand-strong">
            {saving && <Loader2 className="animate-spin" />} Save voice
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
