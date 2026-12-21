import "server-only";
import { promises as fs } from "node:fs";
import { EngineError, resolveEngine, synthesize, type SynthesisRequest, type SynthesisResult } from "./breeze";
import { pcm16ToWav, wavDuration } from "./audio";
import { getVoice, newId, saveHistory, voiceAudioPath } from "./store";
import { DEFAULT_TEMPERATURE } from "@/lib/defaults";
import type { GenerationMode, HistoryItem } from "@/lib/types";

export interface GenerateBody {
  text: string;
  instruction?: string;
  voiceId?: string;
  cfgScale?: number;
  seed?: number;
  temperature?: number;
  mode?: GenerationMode;
  engine?: string;
}

const MAX_CHARS = 2000;
/** Default strength (cfg). The C++ engines need ~2 for vocal-event tags to fire reliably. */
export const DEFAULT_CFG = 2;
const OFFICIAL_MODES = new Set(["fast", "lite", "eager"]);

/** Validate a request body and resolve the voice reference. */
export async function prepareGeneration(body: GenerateBody) {
  const text = body.text?.trim();
  if (!text) throw new EngineError("Text is required.", 400);
  if (text.length > MAX_CHARS) throw new EngineError(`Text is limited to ${MAX_CHARS} characters.`, 400);

  let cfgScale = Math.min(Math.max(Number(body.cfgScale ?? DEFAULT_CFG), 0.5), 8);
  const temperature = Math.min(Math.max(Number(body.temperature ?? DEFAULT_TEMPERATURE), 0), 2);

  let ref: SynthesisRequest["ref"];
  let voiceName: string | undefined;
  let voiceSeed: number | undefined;
  if (body.voiceId) {
    const voice = await getVoice(body.voiceId);
    if (!voice) throw new EngineError("Voice not found.", 404);
    ref = { wav: await fs.readFile(voiceAudioPath(voice.id)), text: voice.refText };
    voiceName = voice.name;
    voiceSeed = voice.seed;
  }
  // Explicit seed > the voice's pinned seed > random.
  const seed = Number.isFinite(body.seed)
    ? Math.floor(Number(body.seed))
    : (voiceSeed ?? Math.floor(Math.random() * 2 ** 31));

  const engine = await resolveEngine(body.engine);
  // The official PyTorch server has no guidance template for a plain clone and returns 500 for
  // cfg > 1 without an instruction; the C++ port supports it.
  if (OFFICIAL_MODES.has(engine.mode ?? "") && ref && !body.instruction?.trim()) cfgScale = 1;
  const id = newId();
  const request: SynthesisRequest = { text, instruction: body.instruction, cfgScale, seed, temperature, ref, engine: engine.id };
  const record = (result: SynthesisResult) => {
    const item: HistoryItem = {
      id,
      mode: body.mode ?? "tts",
      text,
      instruction: body.instruction?.trim() || undefined,
      voiceId: body.voiceId,
      voiceName,
      cfgScale,
      seed,
      temperature,
      duration: Number(wavDuration(result.wav).toFixed(2)),
      elapsedMs: result.elapsedMs,
      ttfaMs: result.ttfaMs,
      engine: engine.id,
      engineLabel: engine.label,
      createdAt: new Date().toISOString(),
    };
    return saveHistory(item, result.wav);
  };
  return { id, request, record };
}

/**
 * Keep each engine request well inside the model's prompt budget (512 tokens, shared with the
 * reference audio + transcript) and its ~2 min per-request audio cap.
 */
const CHUNK_CHARS = 400;

export function splitText(text: string, max = CHUNK_CHARS): string[] {
  const sentences = text.match(/[^.!?。！？\n]+(?:[.!?。！？]+["')\]]*|\n+|$)/g)?.map((s) => s.trim()).filter(Boolean) ?? [text];
  const pieces: string[] = [];
  const push = (s: string) => {
    if (s.length <= max) return pieces.push(s);
    // Over-long sentence: break on commas/semicolons, then hard-wrap on spaces.
    let cur = "";
    for (const part of s.split(/(?<=[,;:，；])\s*/)) {
      if ((cur + " " + part).trim().length > max && cur) {
        pieces.push(cur.trim());
        cur = "";
      }
      cur += " " + part;
      while (cur.trim().length > max) {
        const cut = cur.lastIndexOf(" ", max) > 0 ? cur.lastIndexOf(" ", max) : max;
        pieces.push(cur.slice(0, cut).trim());
        cur = cur.slice(cut);
      }
    }
    if (cur.trim()) pieces.push(cur.trim());
  };
  let group = "";
  for (const s of sentences) {
    if (group && (group + " " + s).length > max) {
      push(group);
      group = s;
    } else group = group ? `${group} ${s}` : s;
  }
  if (group) push(group);
  return pieces;
}

const stripTags = (t: string) => t.replace(/\([^)]*\)|\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();

/**
 * Synthesize text of any length: split into chunks, render them in order and join the audio.
 * Without a reference voice, the first chunk becomes the reference for the rest so the voice
 * stays consistent across the whole script.
 */
export async function synthesizeLong(
  request: SynthesisRequest,
  signal?: AbortSignal,
  onChunk?: (pcm: Uint8Array, sampleRate: number) => void,
): Promise<SynthesisResult> {
  const pieces = splitText(request.text);
  if (pieces.length === 1) return synthesize(request, signal, onChunk);

  const t0 = performance.now();
  const pcm: Buffer[] = [];
  let ref = request.ref;
  let ttfaMs = 0;
  let sampleRate = 24000;
  for (const [i, text] of pieces.entries()) {
    const r = await synthesize({ ...request, text, ref }, signal, onChunk);
    if (i === 0) ttfaMs = r.ttfaMs;
    sampleRate = r.sampleRate;
    pcm.push(r.wav.subarray(44));
    if (!ref && i === 0 && stripTags(text)) ref = { wav: r.wav, text: stripTags(text) };
  }
  return { wav: pcm16ToWav(Buffer.concat(pcm), sampleRate), sampleRate, ttfaMs, elapsedMs: Math.round(performance.now() - t0) };
}
