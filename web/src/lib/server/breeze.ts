import "server-only";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { pcm16ToWav } from "./audio";
import { getSettings } from "./store";
import type { EngineInfo, EngineStatus } from "@/lib/types";

export const BREEZE_URL = process.env.BREEZE_URL ?? "http://127.0.0.1:7860";

export type EngineDef = Omit<EngineInfo, "status"> & { mode?: string };

const ENGINES_FILE = process.env.BB_ENGINES_FILE ?? path.resolve(process.cwd(), "../engines.json");

/**
 * Engines from ../engines.json (re-read each call so edits apply live). The first one returned is
 * the default: the engine picked in Settings if there is one, otherwise the first in the file.
 */
export async function listEngines(): Promise<EngineDef[]> {
  try {
    const list = JSON.parse(await fs.readFile(/* turbopackIgnore: true */ ENGINES_FILE, "utf8")) as EngineDef[];
    if (Array.isArray(list) && list.length) {
      const { defaultEngine } = await getSettings();
      const chosen = list.find((e) => e.id === defaultEngine);
      return chosen ? [chosen, ...list.filter((e) => e !== chosen)] : list;
    }
  } catch {}
  return [{ id: "default", label: "Breeze TTS 2", url: BREEZE_URL }];
}

export async function resolveEngine(id?: string): Promise<EngineDef> {
  const engines = await listEngines();
  if (!id) return engines[0];
  const e = engines.find((x) => x.id === id);
  if (!e) throw new EngineError(`Unknown engine "${id}".`, 400);
  return e;
}

export interface SynthesisRequest {
  text: string;
  instruction?: string;
  cfgScale?: number;
  seed?: number;
  /** Sampling temperature; 0 = near-greedy. Undefined leaves the engine's default. */
  temperature?: number;
  ref?: { wav: Buffer; text: string };
  /** Engine id from engines.json; defaults to the first engine. */
  engine?: string;
}

export interface SynthesisResult {
  wav: Buffer;
  sampleRate: number;
  ttfaMs: number;
  elapsedMs: number;
}

export class EngineError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

const MIN_TEMPERATURE = 0.01;

function buildForm(req: SynthesisRequest) {
  const form = new FormData();
  form.set("text", req.text);
  if (req.instruction?.trim()) form.set("instruction", req.instruction.trim());
  form.set("cfg_scale", String(req.cfgScale ?? 1));
  form.set("seed", String(req.seed ?? 42));
  // The C++ engine treats temperature=0 as "model default (0.9)", so send the smallest real value.
  if (req.temperature !== undefined) form.set("temperature", String(Math.max(req.temperature, MIN_TEMPERATURE)));
  if (req.ref) {
    form.set("ref_audio", new Blob([new Uint8Array(req.ref.wav)], { type: "audio/wav" }), "ref.wav");
    form.set("ref_text", req.ref.text);
  }
  return form;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason);
    });
  });

/** How long a request waits for the single-concurrency engine before giving up. */
const BUSY_TIMEOUT_MS = 10 * 60_000;

async function postSpeech(req: SynthesisRequest, url: string, signal?: AbortSignal) {
  let res: Response;
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      res = await fetch(`${url}/v1/audio/speech`, { method: "POST", body: buildForm(req), signal });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new EngineError(`Engine at ${url} is offline. Start it with ./start-engine.sh (or ./start-compare.sh).`, 503);
    }
    // Busy with a request from outside this app (or one that slipped past the queue): wait and retry.
    if (res.status !== 409 || Date.now() > deadline) break;
    await res.body?.cancel();
    await sleep(500, signal);
  }
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    let msg = detail;
    try {
      msg = JSON.parse(detail).detail ?? detail;
    } catch {}
    if (res.status === 409) throw new EngineError("The engine is busy with another generation — try again in a moment.", 409);
    throw new EngineError(msg || `Engine error ${res.status}`, res.status);
  }
  return res;
}

// Each engine runs one generation at a time; serialize per engine so concurrent requests queue
// instead of failing, while different engines still run in parallel.
const queues = new Map<string, Promise<unknown>>();

/**
 * Run a synthesis (queued behind any in-flight ones). `onChunk` receives raw s16le PCM as the
 * engine streams it; the resolved result holds the complete WAV.
 */
export function synthesize(
  req: SynthesisRequest,
  signal?: AbortSignal,
  onChunk?: (pcm: Uint8Array, sampleRate: number) => void,
): Promise<SynthesisResult> {
  const run = resolveEngine(req.engine).then((engine) => {
    const prev = queues.get(engine.url) ?? Promise.resolve();
    const job = prev.then(() => {
      signal?.throwIfAborted();
      return synthesizeNow(req, engine.url, signal, onChunk);
    });
    queues.set(engine.url, job.catch(() => {}));
    return job;
  });
  return run;
}

async function synthesizeNow(
  req: SynthesisRequest,
  url: string,
  signal?: AbortSignal,
  onChunk?: (pcm: Uint8Array, sampleRate: number) => void,
): Promise<SynthesisResult> {
  const t0 = performance.now();
  const res = await postSpeech(req, url, signal);
  const sampleRate = Number(res.headers.get("x-sample-rate") ?? 24000);
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let ttfaMs = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!ttfaMs) ttfaMs = performance.now() - t0;
    chunks.push(value);
    onChunk?.(value, sampleRate);
  }
  const pcm = Buffer.concat(chunks);
  // keep 16-bit alignment
  const aligned = pcm.length % 2 ? pcm.subarray(0, pcm.length - 1) : pcm;
  return { wav: pcm16ToWav(aligned, sampleRate), sampleRate, ttfaMs: Math.round(ttfaMs), elapsedMs: Math.round(performance.now() - t0) };
}

const execFileP = promisify(execFile);

async function gpuInfo(): Promise<EngineStatus["gpu"]> {
  try {
    const { stdout } = await execFileP("nvidia-smi", ["--query-gpu=name,memory.used,memory.total", "--format=csv,noheader,nounits"], { timeout: 3000 });
    const [name, used, total] = stdout.trim().split("\n")[0].split(",").map((s) => s.trim());
    return { name, usedMiB: Number(used), totalMiB: Number(total) };
  } catch {
    return null;
  }
}

async function probe(url: string): Promise<{ status: EngineInfo["status"]; sampleRate?: number }> {
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000), cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    return res.ok ? { status: "ok", sampleRate: body.sample_rate } : { status: "loading" };
  } catch {
    return { status: "offline" };
  }
}

export async function engineStatus(): Promise<EngineStatus> {
  const [gpu, defs] = await Promise.all([gpuInfo(), listEngines()]);
  const probes = await Promise.all(defs.map((d) => probe(d.url)));
  const engines = defs.map((d, i) => ({ ...d, status: probes[i].status }));
  return { status: engines[0].status, sampleRate: probes[0].sampleRate, url: engines[0].url, engines, gpu };
}
