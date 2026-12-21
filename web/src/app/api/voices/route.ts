import { promises as fs } from "node:fs";
import { normalizeToWav, wavDuration } from "@/lib/server/audio";
import { historyAudioPath, getHistory, listVoices, newId, saveVoice } from "@/lib/server/store";
import { errorResponse } from "@/lib/server/http";
import { VOICE_CATEGORIES, type Voice, type VoiceCategory } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await listVoices());
}

/**
 * Create a voice. Multipart fields:
 *  name, description, category, tags (comma list), language, source ("clone"|"design"),
 *  refText, designPrompt, consent ("true" for clones),
 *  audio (File)  — OR —  historyId (use a previous generation as the reference).
 */
export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const str = (k: string) => String(form.get(k) ?? "").trim();
    const name = str("name");
    const refText = str("refText");
    const source = str("source") === "design" ? "design" : "clone";
    if (!name) return Response.json({ error: "Name is required." }, { status: 400 });
    if (!refText) return Response.json({ error: "A transcript of the reference audio is required." }, { status: 400 });
    if (source === "clone" && str("consent") !== "true")
      return Response.json({ error: "Please confirm you have the right to clone this voice." }, { status: 400 });

    let wav: Buffer;
    const historyId = str("historyId");
    const audio = form.get("audio");
    if (historyId) {
      if (!(await getHistory(historyId))) return Response.json({ error: "Generation not found." }, { status: 404 });
      wav = await fs.readFile(historyAudioPath(historyId));
    } else if (audio instanceof Blob) {
      wav = await normalizeToWav(Buffer.from(await audio.arrayBuffer()));
    } else {
      return Response.json({ error: "Reference audio is required." }, { status: 400 });
    }

    const duration = wavDuration(wav);
    if (duration < 2) return Response.json({ error: "Reference audio must contain at least 2 seconds of speech." }, { status: 400 });

    const category = (VOICE_CATEGORIES as readonly string[]).includes(str("category"))
      ? (str("category") as VoiceCategory)
      : "Conversational";
    const voice: Voice = {
      id: newId(),
      name,
      description: str("description"),
      category,
      tags: str("tags").split(",").map((t) => t.trim()).filter(Boolean).slice(0, 8),
      source,
      refText,
      designPrompt: str("designPrompt") || undefined,
      language: str("language") === "zh" ? "zh" : "en",
      duration: Number(duration.toFixed(2)),
      createdAt: new Date().toISOString(),
    };
    await saveVoice(voice, wav);
    return Response.json(voice, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
