"use client";
import type { EngineStatus, HistoryItem, Voice } from "@/lib/types";

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export const api = {
  status: () => fetch("/api/status", { cache: "no-store" }).then((r) => json<EngineStatus>(r)),
  voices: () => fetch("/api/voices", { cache: "no-store" }).then((r) => json<Voice[]>(r)),
  createVoice: (form: FormData) => fetch("/api/voices", { method: "POST", body: form }).then((r) => json<Voice>(r)),
  updateVoice: (id: string, patch: Partial<Omit<Voice, "seed">> & { seed?: number | null }) =>
    fetch(`/api/voices/${id}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => json<Voice>(r)),
  deleteVoice: (id: string) => fetch(`/api/voices/${id}`, { method: "DELETE" }).then((r) => json(r)),
  history: (mode?: string) =>
    fetch(`/api/history${mode ? `?mode=${mode}` : ""}`, { cache: "no-store" }).then((r) => json<HistoryItem[]>(r)),
  deleteHistory: (id: string) => fetch(`/api/history/${id}`, { method: "DELETE" }).then((r) => json(r)),
  generate: (
    body: { text: string; instruction?: string; voiceId?: string; cfgScale?: number; seed?: number; temperature?: number; mode?: string; engine?: string },
    signal?: AbortSignal,
  ) =>
    fetch("/api/tts", { method: "POST", body: JSON.stringify(body), signal }).then((r) => json<HistoryItem>(r)),
  setDefaultEngine: (id: string) =>
    fetch("/api/settings", { method: "PUT", body: JSON.stringify({ defaultEngine: id }) }).then((r) => json<{ defaultEngine?: string }>(r)),
  generateMusic: (body: { prompt: string; duration?: number; seed?: number }) =>
    fetch("/api/music", { method: "POST", body: JSON.stringify(body) }).then((r) => json<HistoryItem>(r)),
  mix: (body: { speechId: string; musicId: string; levelDb?: number; duck?: boolean; intro?: number; outro?: number }) =>
    fetch("/api/music/mix", { method: "POST", body: JSON.stringify(body) }).then((r) => json<HistoryItem>(r)),
  transcribe: (audio: Blob) => {
    const f = new FormData();
    f.set("audio", audio, "clip");
    return fetch("/api/transcribe", { method: "POST", body: f }).then((r) => json<{ text: string; language: string }>(r));
  },
};

export const historyAudioUrl = (id: string, download = false) => `/api/history/${id}/audio${download ? "?download" : ""}`;
export const voiceAudioUrl = (id: string, download = false) => `/api/voices/${id}/audio${download ? "?download" : ""}`;

export function formatTime(s: number) {
  if (!Number.isFinite(s)) return "0:00";
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

export function timeAgo(iso: string) {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

/**
 * Stream a generation as raw PCM. Plays nothing itself — feed chunks to a PcmStreamPlayer.
 * Resolves with the saved history item once the stream ends.
 */
export async function streamGenerate(
  body: { text: string; instruction?: string; voiceId?: string; cfgScale?: number; seed?: number; temperature?: number; mode?: string; engine?: string },
  push: (bytes: Uint8Array) => void,
  signal?: AbortSignal,
  onFirstByte?: () => void,
): Promise<HistoryItem> {
  const res = await fetch("/api/tts/stream", { method: "POST", body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `Request failed (${res.status})`);
  }
  const id = res.headers.get("x-history-id")!;
  const reader = res.body.getReader();
  let first = true;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (first) {
      first = false;
      onFirstByte?.();
    }
    push(value);
  }
  const item = await fetch(`/api/history/${id}`, { cache: "no-store" });
  if (!item.ok) throw new Error("Generation failed before completing.");
  return item.json();
}
