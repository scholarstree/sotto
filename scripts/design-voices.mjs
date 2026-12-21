// Design voices from a spec file using Breeze's recommended prompt style, keep the best of
// several takes (verified by transcript), save them to the library, then render a showcase line.
// Usage: node scripts/design-voices.mjs scripts/voice-specs/office-politics.json [Name,Name]
import fs from "node:fs";
import path from "node:path";

const B = process.env.BB_URL ?? "http://localhost:3210";
const TAKES = Number(process.env.TAKES ?? 3);
const spec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const only = process.argv[3]?.split(",");
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const OUT = path.resolve(import.meta.dirname, "../data/samples", slug(spec.category));
fs.mkdirSync(OUT, { recursive: true });

async function call(url, body) {
  const res = await fetch(B + url, body instanceof FormData ? { method: "POST", body } : { method: "POST", body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? res.status);
  return json;
}
const words = (s) => s.toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);
/** Fraction of intended words recovered, in order (LCS / intended length). */
function wordMatch(intended, heard) {
  const a = words(intended), b = words(heard);
  const dp = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return dp[a.length][b.length] / a.length;
}
async function transcriptScore(historyId, text) {
  const wav = await (await fetch(`${B}/api/history/${historyId}/audio`)).blob();
  const f = new FormData();
  f.set("audio", wav, "take.wav");
  const { text: heard } = await call("/api/transcribe", f);
  return wordMatch(text, heard);
}
async function saveSample(historyId, name) {
  const wav = Buffer.from(await (await fetch(`${B}/api/history/${historyId}/audio`)).arrayBuffer());
  fs.writeFileSync(path.join(OUT, `${name.replace(/[^A-Za-z0-9+]+/g, "_")}.wav`), wav);
}

const existing = await (await fetch(B + "/api/voices")).json();

for (const v of spec.voices) {
  if (only && !only.includes(v.name)) continue;
  // Several takes with different seeds; keep the most accurate, ties broken by first.
  // A voice may carry its own in-character reference line; otherwise use the spec's shared one.
  const refText = v.refText ?? spec.refText;
  let best = null;
  for (let t = 0; t < TAKES; t++) {
    const take = await call("/api/tts", { text: refText, instruction: v.prompt, cfgScale: 4, mode: "design" });
    const score = await transcriptScore(take.id, refText);
    if (!best || score > best.score) best = { take, score };
    if (score === 1) break;
  }
  const f = new FormData();
  Object.entries({ name: v.name, description: v.prompt, category: spec.category, tags: v.tags, source: "design", language: "en",
    historyId: best.take.id, refText, designPrompt: v.prompt }).forEach(([k, val]) => f.set(k, val));
  const voice = await call("/api/voices", f);
  const show = await call("/api/tts", { text: spec.showText, voiceId: voice.id, mode: "tts" });
  const showScore = await transcriptScore(show.id, spec.showText);
  await saveSample(show.id, v.name);
  console.log(`OK ${v.name}: ref ${best.take.duration}s match ${(best.score * 100).toFixed(0)}% | sample ${show.duration}s match ${(showScore * 100).toFixed(0)}%`);
}

for (const b of only ? [] : spec.baselines ?? []) {
  const voice = existing.find((x) => x.name === b.voice);
  if (!voice) continue;
  const show = await call("/api/tts", { text: spec.showText, voiceId: voice.id, instruction: b.instruction, cfgScale: b.instruction ? 3 : 1, mode: "tts" });
  await saveSample(show.id, b.label);
  console.log(`BASELINE ${b.label}: ${show.duration}s`);
}
