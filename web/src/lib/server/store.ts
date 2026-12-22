import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import type { HistoryItem, Voice } from "@/lib/types";

export const DATA_DIR = process.env.BB_DATA_DIR ?? path.resolve(process.cwd(), "../data");
const VOICES_DIR = path.join(DATA_DIR, "voices");
const HISTORY_DIR = path.join(DATA_DIR, "history");

async function ensureDirs() {
  await fs.mkdir(VOICES_DIR, { recursive: true });
  await fs.mkdir(HISTORY_DIR, { recursive: true });
}

const SAFE_ID = /^[A-Za-z0-9_-]{6,40}$/;
export function assertId(id: string) {
  if (!SAFE_ID.test(id)) throw new Error("Invalid id");
  return id;
}

export const newId = () => nanoid(12);

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/* ---------- Settings ---------- */

export interface Settings {
  /** Id of the speech engine (from engines.json) used when a request names none. */
  defaultEngine?: string;
}

const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");

export async function getSettings(): Promise<Settings> {
  return (await readJson<Settings>(SETTINGS_FILE)) ?? {};
}

export async function saveSettings(settings: Settings) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  return settings;
}

/* ---------- Voices ---------- */

export const voiceDir = (id: string) => path.join(VOICES_DIR, assertId(id));
export const voiceAudioPath = (id: string) => path.join(voiceDir(id), "ref.wav");

export async function listVoices(): Promise<Voice[]> {
  await ensureDirs();
  const ids = await fs.readdir(VOICES_DIR);
  const voices = await Promise.all(
    ids.filter((id) => SAFE_ID.test(id)).map((id) => readJson<Voice>(path.join(VOICES_DIR, id, "meta.json"))),
  );
  return voices.filter((v): v is Voice => !!v).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getVoice(id: string): Promise<Voice | null> {
  return readJson<Voice>(path.join(voiceDir(id), "meta.json"));
}

export async function saveVoice(voice: Voice, wav?: Buffer) {
  await ensureDirs();
  const dir = voiceDir(voice.id);
  await fs.mkdir(dir, { recursive: true });
  if (wav) await fs.writeFile(path.join(dir, "ref.wav"), wav);
  await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify(voice, null, 2));
  return voice;
}

export async function deleteVoice(id: string) {
  await fs.rm(voiceDir(id), { recursive: true, force: true });
}

/* ---------- History ---------- */

export const historyAudioPath = (id: string) => path.join(HISTORY_DIR, `${assertId(id)}.wav`);

export async function listHistory(limit = 200): Promise<HistoryItem[]> {
  await ensureDirs();
  const files = (await fs.readdir(HISTORY_DIR)).filter((f) => f.endsWith(".json"));
  const items = await Promise.all(files.map((f) => readJson<HistoryItem>(path.join(HISTORY_DIR, f))));
  return items
    .filter((v): v is HistoryItem => !!v)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

export async function getHistory(id: string) {
  return readJson<HistoryItem>(path.join(HISTORY_DIR, `${assertId(id)}.json`));
}

export async function saveHistory(item: HistoryItem, wav: Buffer) {
  await ensureDirs();
  await fs.writeFile(historyAudioPath(item.id), wav);
  await fs.writeFile(path.join(HISTORY_DIR, `${item.id}.json`), JSON.stringify(item, null, 2));
  return item;
}

export async function deleteHistory(id: string) {
  await fs.rm(historyAudioPath(id), { force: true });
  await fs.rm(path.join(HISTORY_DIR, `${assertId(id)}.json`), { force: true });
}
