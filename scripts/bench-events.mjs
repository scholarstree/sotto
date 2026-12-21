// Does each engine actually perform vocal-event tags? Renders lines that START with an event
// (so the event shows up as a delay before the first word), across engines, cfg and tag syntax.
// Writes wavs + manifest to data/bench/events/; scored by scripts/score-events.py.
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "data/bench/events");
fs.mkdirSync(OUT, { recursive: true });
const engines = JSON.parse(fs.readFileSync(path.join(ROOT, "engines.json"), "utf8"));
const voices = fs.readdirSync(path.join(ROOT, "data/voices")).map((id) => JSON.parse(fs.readFileSync(path.join(ROOT, "data/voices", id, "meta.json"))));
const pen = voices.find((v) => v.name === "Penelope");
const penWav = fs.readFileSync(path.join(ROOT, "data/voices", pen.id, "ref.wav"));

const LINE = "Honestly, I did not see that coming. Let's talk about it after the meeting.";
const variants = [
  ["none", LINE],
  ["(laugh)", `(laugh) ${LINE}`],
  ["[laugh]", `[laugh] ${LINE}`],
  ["(cough)", `(cough) ${LINE}`],
  ["[cough]", `[cough] ${LINE}`],
];
const SEEDS = [11, 22, 33];
const pcmToWav = (pcm) => {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
};

const manifest = [];
const jobs = engines.map(async (e) => {
  for (const cfg of e.mode === "lite" || e.mode === "fast" ? [1, 2.5] : [1, 2.5]) {
    for (const [tag, text] of variants) {
      for (const seed of SEEDS) {
        const f = new FormData();
        f.set("text", text); f.set("cfg_scale", String(cfg)); f.set("seed", String(seed));
        f.set("ref_audio", new Blob([penWav], { type: "audio/wav" }), "ref.wav"); f.set("ref_text", pen.refText);
        const res = await fetch(`${e.url}/v1/audio/speech`, { method: "POST", body: f });
        if (!res.ok) { console.log("ERR", e.id, cfg, tag, res.status, await res.text()); continue; }
        const name = `${e.id}_cfg${cfg}_${tag.replace(/[()[\]]/g, (c) => ({ "(": "p-", ")": "", "[": "b-", "]": "" })[c])}_s${seed}.wav`;
        fs.writeFileSync(path.join(OUT, name), pcmToWav(Buffer.from(await res.arrayBuffer())));
        manifest.push({ file: name, engine: e.id, cfg, tag, seed });
      }
    }
  }
});
await Promise.all(jobs); // engines are separate processes, so run them in parallel
fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log("rendered", manifest.length);
