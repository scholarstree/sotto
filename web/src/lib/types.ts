export type VoiceSource = "clone" | "design";

export const VOICE_CATEGORIES = [
  "Conversational",
  "Narration",
  "Characters",
  "Social",
  "Education",
  "Ads & Promo",
  "Entertainment",
  "ASMR Female",
  "Old Male Narration",
  "Stoic Narration",
  "Office Politics",
  "Kids Animation",
  "Grandpa",
  "Meditative News",
] as const;
export type VoiceCategory = (typeof VOICE_CATEGORIES)[number];

export interface Voice {
  id: string;
  name: string;
  description: string;
  category: VoiceCategory;
  tags: string[];
  source: VoiceSource;
  /** Exact transcript of ref.wav — required by Breeze for cloning. */
  refText: string;
  /** The design prompt used to create this voice, if designed. */
  designPrompt?: string;
  language: "en" | "zh";
  duration: number;
  /** Seed used by default whenever this voice is picked (locks its sound across takes). */
  seed?: number;
  /** Bookmarked voices are listed first and can be filtered on. */
  bookmarked?: boolean;
  createdAt: string;
}

export type GenerationMode = "tts" | "design" | "clone-preview" | "compare" | "music" | "mix" | "script" | "script-line";

export interface HistoryItem {
  id: string;
  mode: GenerationMode;
  text: string;
  instruction?: string;
  voiceId?: string;
  voiceName?: string;
  cfgScale: number;
  seed: number;
  /** Sampling temperature (C++ engines only); 0 = near-greedy. */
  temperature?: number;
  duration: number;
  /** ms from request to completed audio */
  elapsedMs: number;
  /** ms to first audio chunk from the model */
  ttfaMs: number;
  /** Engine id from engines.json that rendered this take. */
  engine?: string;
  engineLabel?: string;
  /** Set on a mix: the speech take and the music track it was made from. */
  mix?: { speechId: string; musicId: string; musicPrompt: string; levelDb: number; duck: boolean; intro: number; outro: number };
  createdAt: string;
}

export interface EngineInfo {
  id: string;
  mode?: string;
  label: string;
  detail?: string;
  url: string;
  status: "ok" | "loading" | "offline";
}

export interface EngineStatus {
  /** Status of the primary (first) engine. */
  status: "ok" | "loading" | "offline";
  sampleRate?: number;
  url: string;
  engines: EngineInfo[];
  gpu?: { name: string; usedMiB: number; totalMiB: number } | null;
  music?: MusicStatus;
  mcp?: McpStatus;
}

export interface McpStatus {
  status: "ok" | "offline";
  /** local: no sign-in, this machine only. remote: GitHub sign-in behind a public URL. */
  mode?: "local" | "remote";
  /** The address an MCP client connects to. */
  url: string;
}

export interface MusicStatus {
  status: "ok" | "offline";
  url: string;
  /** Whether the model is in memory now; it loads on the first request. */
  loaded?: boolean;
  /** The model the next request will use: medium (GPU) or small-music (CPU). */
  model?: string | null;
  device?: string | null;
  /** Why no model can be loaded right now, if that is the case. */
  problem?: string | null;
  maxDuration?: number;
}
