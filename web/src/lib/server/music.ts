import "server-only";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { wavDuration } from "./audio";
import { EngineError } from "./breeze";
import { getHistory, historyAudioPath, newId, saveHistory } from "./store";
import type { HistoryItem, McpStatus, MusicStatus } from "@/lib/types";

export const MUSIC_URL = process.env.BB_MUSIC_URL ?? "http://127.0.0.1:7880";

const MAX_PROMPT_CHARS = 1000;
const MIN_DURATION = 5;
const MAX_DURATION = 380;

export async function musicStatus(): Promise<MusicStatus> {
  try {
    const res = await fetch(`${MUSIC_URL}/health`, { signal: AbortSignal.timeout(2000), cache: "no-store" });
    if (!res.ok) return { status: "offline", url: MUSIC_URL };
    const b = await res.json();
    return { status: "ok", url: MUSIC_URL, loaded: b.loaded, model: b.model, device: b.device, problem: b.problem, maxDuration: b.max_duration };
  } catch {
    return { status: "offline", url: MUSIC_URL };
  }
}

/**
 * Stable Audio 3 takes optional "Key: Value" tags before the description. Ask for an
 * instrumental music track unless the prompt already sets its own tags.
 */
export function enginePrompt(prompt: string): string {
  return /^\s*(TrackType|VocalType|Genre|Instruments|Format)\s*:/i.test(prompt) ? prompt : `TrackType: Music, VocalType: Instrumental, ${prompt}`;
}

const MCP_URL = (process.env.BB_MCP_URL ?? "http://127.0.0.1:48765").replace(/\/$/, "");

/** Whether the MCP server is up, and the address clients should use. */
export async function mcpStatus(): Promise<McpStatus> {
  try {
    const res = await fetch(`${MCP_URL}/healthz`, { signal: AbortSignal.timeout(2000), cache: "no-store" });
    const b = await res.json();
    if (!res.ok || !b.ok) throw new Error("not ready");
    return { status: "ok", mode: b.mode === "remote" ? "remote" : "local", url: typeof b.url === "string" ? b.url : `${MCP_URL}/mcp` };
  } catch {
    return { status: "offline", url: `${MCP_URL}/mcp` };
  }
}

export interface MusicBody {
  prompt: string;
  duration?: number;
  seed?: number;
}

/** Generate one instrumental track and save it to history. */
export async function generateMusic(body: MusicBody, signal?: AbortSignal): Promise<HistoryItem> {
  const prompt = body.prompt?.trim();
  if (!prompt) throw new EngineError("A prompt is required.", 400);
  if (prompt.length > MAX_PROMPT_CHARS) throw new EngineError(`The prompt is limited to ${MAX_PROMPT_CHARS} characters.`, 400);
  const duration = Math.round(Math.min(Math.max(Number(body.duration ?? 30), MIN_DURATION), MAX_DURATION));
  const seed = Number.isFinite(body.seed) ? Math.floor(Number(body.seed)) : Math.floor(Math.random() * 2 ** 31);

  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(`${MUSIC_URL}/v1/music/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: enginePrompt(prompt), duration, seed }),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new EngineError(`The music engine at ${MUSIC_URL} is offline. Start it with ./start-music.sh.`, 503);
  }
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new EngineError(typeof detail.detail === "string" ? detail.detail : `Music engine error ${res.status}`, res.status);
  }
  const wav = Buffer.from(await res.arrayBuffer());
  const model = res.headers.get("x-model") ?? "medium";
  const device = res.headers.get("x-device") === "cpu" ? "CPU" : "GPU";
  const item: HistoryItem = {
    id: newId(),
    mode: "music",
    text: prompt,
    cfgScale: 0,
    seed,
    duration: Number(wavDuration(wav).toFixed(2)),
    elapsedMs: Math.round(performance.now() - t0),
    ttfaMs: 0,
    engine: `music-${model}`,
    engineLabel: `Stable Audio 3 ${model} · ${device}`,
    createdAt: new Date().toISOString(),
  };
  return saveHistory(item, wav);
}

/* ---------- Mixing a speech take over a music track ---------- */

/** Level of the parts of a 16-bit WAV that are not silence, in dBFS. */
export function activeLevelDb(wav: Buffer): number {
  const sampleRate = wav.readUInt32LE(24);
  const channels = wav.readUInt16LE(22);
  const block = Math.max(1, Math.round(sampleRate * 0.05)) * channels;
  const samples = Math.floor((wav.length - 44) / 2);
  let sum = 0;
  let count = 0;
  for (let start = 0; start + block <= samples; start += block) {
    let s = 0;
    for (let i = start; i < start + block; i++) {
      const v = wav.readInt16LE(44 + i * 2) / 32768;
      s += v * v;
    }
    const mean = s / block;
    // Skip blocks below -50 dBFS so pauses do not pull the figure down.
    if (mean > 1e-5) {
      sum += mean;
      count++;
    }
  }
  return count ? 10 * Math.log10(sum / count) : -90;
}

export interface MixOptions {
  /** Music level under the voice, in dB relative to the voice (negative = quieter). */
  levelDb: number;
  /** Play the music louder before and after the voice, and lower it while the voice speaks. */
  duck: boolean;
  /** Seconds of music before the voice starts and after it ends. */
  intro: number;
  outro: number;
}

/** How much louder the music plays outside the voice when ducking is on. */
export const DUCK_LIFT_DB = 9;
const RAMP_S = 0.8;

/** The ffmpeg arguments for a mix. Kept separate so the filter graph can be tested. */
export function mixArgs(
  speechPath: string,
  musicPath: string,
  outPath: string,
  o: MixOptions & { speechDuration: number; musicGainDb: number },
): string[] {
  const total = o.intro + o.speechDuration + o.outro;
  const under = 10 ** (o.musicGainDb / 20);
  const lifted = 10 ** ((o.musicGainDb + DUCK_LIFT_DB) / 20);
  const f = (n: number) => n.toFixed(4);
  // Lower the music as the voice comes in and raise it again once the voice has finished.
  const down = Math.max(o.intro - RAMP_S, 0);
  const up = o.intro + o.speechDuration;
  const envelope =
    `if(lt(t,${f(down)}),${f(lifted)},` +
    `if(lt(t,${f(down + RAMP_S)}),${f(lifted)}+(${f(under)}-${f(lifted)})*(t-${f(down)})/${f(RAMP_S)},` +
    `if(lt(t,${f(up)}),${f(under)},` +
    `if(lt(t,${f(up + RAMP_S)}),${f(under)}+(${f(lifted)}-${f(under)})*(t-${f(up)})/${f(RAMP_S)},${f(lifted)}))))`;
  const volume = o.duck && (o.intro > 0 || o.outro > 0) ? `volume='${envelope.replaceAll(",", "\\,")}':eval=frame` : `volume=${f(under)}`;
  const fadeOut = Math.min(Math.max(o.outro, 0.3), 3);
  const graph = [
    // pan, not a plain upmix: an upmix would drop a mono voice by 3 dB.
    `[0:a]aresample=44100,pan=stereo|c0=c0|c1=c0,adelay=${Math.round(o.intro * 1000)}:all=1,apad=whole_dur=${f(total)}[voice]`,
    `[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,${volume},afade=t=in:d=0.5,afade=t=out:st=${f(total - fadeOut)}:d=${f(fadeOut)}[bed]`,
    `[voice][bed]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97[out]`,
  ].join(";");
  return [
    "-hide_banner", "-loglevel", "error", "-y",
    "-i", speechPath,
    // Loop the track so a short one still covers a long take.
    "-stream_loop", "-1", "-i", musicPath,
    "-filter_complex", graph, "-map", "[out]",
    "-t", f(total), "-ar", "44100", "-ac", "2", "-sample_fmt", "s16", "-bitexact", outPath,
  ];
}

function ffmpeg(args: string[], timeoutMs = 300_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", (e) => reject(new EngineError(`ffmpeg could not be started: ${e.message}`, 500)));
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) resolve();
      else reject(new EngineError(`ffmpeg failed: ${stderr.slice(-400)}`, 500));
    });
  });
}

const clamp = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : fallback;
};

export interface MixBody extends Partial<MixOptions> {
  speechId: string;
  musicId: string;
}

/** Mix a speech take from history over a music track from history and save the result. */
export async function mixTake(body: MixBody): Promise<HistoryItem> {
  const speech = body.speechId ? await getHistory(body.speechId).catch(() => null) : null;
  const music = body.musicId ? await getHistory(body.musicId).catch(() => null) : null;
  if (!speech || speech.mode === "music" || speech.mode === "mix") throw new EngineError("Pick a speech take to mix.", 400);
  if (!music || music.mode !== "music") throw new EngineError("Pick a music track to mix.", 400);

  const options: MixOptions = {
    levelDb: clamp(body.levelDb, -40, 0, -18),
    duck: body.duck !== false,
    intro: clamp(body.intro, 0, 30, 3),
    outro: clamp(body.outro, 0, 30, 4),
  };
  const speechPath = historyAudioPath(speech.id);
  const musicPath = historyAudioPath(music.id);
  const [speechWav, musicWav] = await Promise.all([fs.readFile(speechPath), fs.readFile(musicPath)]);
  // Set the music relative to the voice as measured, so the same setting sounds the same on any pair.
  const musicGainDb = activeLevelDb(speechWav) + options.levelDb - activeLevelDb(musicWav);

  const t0 = performance.now();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sotto-mix-"));
  try {
    const out = path.join(dir, "mix.wav");
    await ffmpeg(mixArgs(speechPath, musicPath, out, { ...options, speechDuration: wavDuration(speechWav), musicGainDb }));
    const wav = await fs.readFile(out);
    const item: HistoryItem = {
      id: newId(),
      mode: "mix",
      text: speech.text,
      voiceId: speech.voiceId,
      voiceName: speech.voiceName,
      cfgScale: 0,
      seed: music.seed,
      duration: Number(wavDuration(wav).toFixed(2)),
      elapsedMs: Math.round(performance.now() - t0),
      ttfaMs: 0,
      engine: "mix",
      engineLabel: "Voice + music",
      mix: { speechId: speech.id, musicId: music.id, musicPrompt: music.text, ...options },
      createdAt: new Date().toISOString(),
    };
    return await saveHistory(item, wav);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
