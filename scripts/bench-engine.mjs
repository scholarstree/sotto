// Benchmark a Breeze-compatible engine (/v1/audio/speech): time to first audio, real-time factor, peak VRAM.
// Usage: node scripts/bench-engine.mjs <label> [engineUrl]
//   BENCH_VOICE=<library voice name> picks the clone reference (default "Penelope").
// Run it with only this engine loaded: peak VRAM is the whole GPU's memory in use.
// Audio goes to data/bench/<label>/; a summary without audio goes to docs/benchmarks/<label>.json.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const label = process.argv[2] ?? "engine";
const URL_ = process.argv[3] ?? "http://127.0.0.1:7860";
const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "data/bench", label);
fs.mkdirSync(OUT, { recursive: true });
const voices = fs.readdirSync(path.join(ROOT, "data/voices")).map((id) => JSON.parse(fs.readFileSync(path.join(ROOT, "data/voices", id, "meta.json"))));
const VOICE = process.env.BENCH_VOICE ?? "Penelope";
const pen = voices.find((v) => v.name === VOICE);
if (!pen) throw new Error(`No library voice named "${VOICE}"; set BENCH_VOICE to one of yours.`);
const penWav = fs.readFileSync(path.join(ROOT, "data/voices", pen.id, "ref.wav"));
const TEXT = "The lighthouse had stood empty for forty years when the new keeper arrived. She climbed the stairs slowly, lit the lamp, and watched its beam sweep out across the dark water.";
const LONG = (TEXT + " ").repeat(3).trim();
const cases = [
  ["design", { text: TEXT, instruction: "Female, 40s, British RP. Mid-low pitch, smooth clear texture. Calm, wry mentor.", cfg_scale: "4" }],
  ["clone", { text: TEXT, ref: true, cfg_scale: "1" }],
  ["clone+direction", { text: TEXT, ref: true, instruction: "Lower and more confidential, quietly amused.", cfg_scale: "3" }],
  ["clone-long", { text: LONG, ref: true, cfg_scale: "1" }],
];
const vram = () => Number(execFileSync("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"]).toString().trim());
let peak = vram();
const poll = setInterval(() => (peak = Math.max(peak, vram())), 200);

async function run(fields) {
  const f = new FormData();
  f.set("text", fields.text);
  if (fields.instruction) f.set("instruction", fields.instruction);
  f.set("cfg_scale", fields.cfg_scale);
  f.set("seed", "7");
  if (fields.ref) {
    f.set("ref_audio", new Blob([penWav], { type: "audio/wav" }), "ref.wav");
    f.set("ref_text", pen.refText);
  }
  const t0 = performance.now();
  const res = await fetch(`${URL_}/v1/audio/speech`, { method: "POST", body: f });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const reader = res.body.getReader();
  const chunks = [];
  let ttfa = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!ttfa) ttfa = performance.now() - t0;
    chunks.push(value);
  }
  return { pcm: Buffer.concat(chunks), ttfa, total: performance.now() - t0 };
}

const rows = [];
await run(cases[0][1]); // warm-up
for (const [name, fields] of cases) {
  const r = await run(fields);
  const secs = r.pcm.length / 48000;
  const file = path.join(OUT, `${name}.pcm`);
  fs.writeFileSync(file, r.pcm);
  rows.push({ name, ttfaMs: Math.round(r.ttfa), audioS: +secs.toFixed(1), rtf: +(r.total / 1000 / secs).toFixed(2), text: fields.text });
}
clearInterval(poll);
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ label, peakVramMiB: peak, rows }, null, 2));
const gpu = execFileSync("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]).toString().trim();
const SUMMARY = path.join(ROOT, "docs/benchmarks");
fs.mkdirSync(SUMMARY, { recursive: true });
fs.writeFileSync(
  path.join(SUMMARY, `${label}.json`),
  JSON.stringify({ label, gpu, date: new Date().toISOString().slice(0, 10), seed: 7, textChars: TEXT.length, peakVramMiB: peak,
    rows: rows.map(({ text, ...r }) => r) }, null, 2) + "\n",
);
console.log(label, "peak VRAM", peak, "MiB");
for (const r of rows) console.log(`  ${r.name.padEnd(16)} TTFA ${String(r.ttfaMs).padStart(5)} ms  audio ${r.audioS}s  RTF ${r.rtf}`);
