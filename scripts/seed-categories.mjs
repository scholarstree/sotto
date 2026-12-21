// Design voices for the ASMR Female and Old Male Narration categories, save them to the
// library, then render a showcase line with each saved voice. Usage: node scripts/seed-categories.mjs
import fs from "node:fs";
import path from "node:path";

const B = process.env.BB_URL ?? "http://localhost:3210";
const OUT = path.resolve(import.meta.dirname, "../data/samples");

const ASMR_REF = "Hi... welcome back. Get comfortable, take a slow breath in... and let it out. I'm right here with you.";
const ASMR_SHOW = "(breath) Shh... it's okay. Let your shoulders soften... your jaw relax... There's nowhere you need to be right now. Just listen to my voice... and drift.";
const OLD_REF = "For millions of years, this coastline has been shaped by wind and water. Today, it is home to some of the most remarkable creatures on Earth.";
const OLD_SHOW = "As the sun rises over the savanna, the herd begins to move. For the young calf, born only hours ago, this will be the longest journey of its life. Chapter one. The letter arrived on a Tuesday, and nothing was ever the same again.";

const STOIC_REF = "You cannot control what happens to you. You can only control how you respond. That is where your power lives.";
const STOIC_SHOW = "You have power over your mind, not outside events. Realize this, and you will find strength. The obstacle in the path becomes the path. So stand firm. Breathe. And begin again.";

const SETS = [
  {
    category: "ASMR Female", ref: ASMR_REF, show: ASMR_SHOW, direction: "Soft, slow ASMR whisper, very close to the microphone.",
    voices: [
      ["Velvet", "soft-spoken, warm, close-mic", "A young woman speaking in a soft, warm ASMR whisper, very close to the microphone, slow and soothing."],
      ["Lumi", "airy, breathy, dreamy", "A light, airy, breathy young female whisper, dreamy and delicate, gentle ASMR delivery."],
      ["Nora", "sleepy, bedtime, low", "A sleepy, mellow young woman speaking softly in a gentle bedtime ASMR whisper, calm and relaxed."],
      ["Elodie", "british, soft-spoken, elegant", "A soft-spoken British woman in her thirties, elegant and calm, gentle ASMR murmuring, intimate and slow."],
      ["Maple", "southern, honeyed, gentle", "A gentle young woman with a soft American Southern accent, honeyed and slow, whispering ASMR style."],
      ["Serena", "spa, mature, calming", "A mature, calming female spa therapist voice, low and smooth, soft-spoken ASMR, unhurried and reassuring."],
      ["Mira", "playful, smiling whisper", "A sweet, playful young woman whispering with a smile in her voice, soft giggly ASMR tone, cozy and friendly."],
      ["Hazel", "deep, sultry, velvety", "A deep, velvety, low-pitched female voice, slow and sultry, soft ASMR whisper with a rich warm texture."],
    ],
  },
  {
    category: "Old Male Narration", ref: OLD_REF, show: OLD_SHOW, direction: "Polished, measured professional narration.",
    voices: [
      ["Graham", "documentary, deep, american", "A mature American male documentary narrator in his fifties, deep warm baritone, polished and authoritative, nature-documentary style, measured pace."],
      ["Alistair", "documentary, british, wildlife", "A mature British male wildlife documentary narrator in his fifties, rich and refined, gentle wonder in his voice, calm and precise."],
      ["Victor", "documentary, epic, cinematic", "A powerful mature male narrator in his late forties, deep and resonant, cinematic and dramatic, like an epic history documentary."],
      ["Julian", "audiobook, literary, warm", "A warm, intelligent male audiobook narrator in his forties, smooth mid-low voice, expressive but restrained, literary fiction style."],
      ["Daniel", "audiobook, thriller, tense", "A mature male thriller audiobook narrator in his forties, low and controlled, quietly tense and gripping, crisp diction."],
      ["Russell", "documentary, science, curious", "A friendly, curious male science documentary narrator in his fifties, warm and clear, engaging and thoughtful pacing."],
      ["Benedict", "audiobook, british, classic", "A polished British male audiobook narrator in his late forties, velvety baritone, classic and elegant storytelling."],
      ["Marcus Reed", "documentary, smooth, velvet", "A smooth, velvety deep male voice in his fifties, calm and confident, premium documentary narration, slow and rich."],
    ],
  },
  {
    category: "Stoic Narration", ref: STOIC_REF, show: STOIC_SHOW, direction: "Calm, stoic, deliberate narration with weighty pauses.",
    voices: [
      ["Cato", "male, deep, grounded", "A deep, grounded male voice in his forties, calm and stoic, slow deliberate delivery with weighty pauses, like a philosophy narration channel."],
      ["Aurelius", "male, wise, measured", "A wise, measured male narrator in his fifties, low resonant baritone, serene and unshakable, reflective stoic philosophy reading."],
      ["Seneca", "male, british, contemplative", "A contemplative British male narrator in his forties, warm low voice, calm and thoughtful, quietly profound."],
      ["Ronan", "male, intense, motivational", "A firm, intense male voice in his thirties, low and controlled, disciplined and resolute, stoic motivational narration."],
      ["Atlas Grey", "male, gravelly, cinematic", "A gravelly, cinematic male narrator in his forties, deep and slow, stoic and powerful, dramatic pauses."],
      ["Lucan", "male, soft, introspective", "A soft-spoken, introspective male voice in his thirties, calm and steady, gentle but unwavering, meditative stoic tone."],
      ["Livia", "female, composed, authoritative", "A composed, authoritative woman in her forties, low and steady voice, calm and stoic, deliberate pacing with quiet strength."],
      ["Athena", "female, wise, resonant", "A wise, resonant female narrator in her fifties, warm low alto, serene and grounded, reflective philosophical delivery."],
      ["Iris", "female, british, measured", "A measured British female narrator in her thirties, clear and calm, cool composure, thoughtful stoic reading."],
      ["Valeria", "female, firm, motivational", "A firm, focused woman in her thirties, low and controlled, disciplined and resolute, stoic motivational narration."],
      // Variations on Iris (measured British female) — user favourite.
      ["Imogen", "female, british, measured, warmer", "A measured British female narrator in her thirties, clear and calm with a slightly warmer tone, cool composure, thoughtful stoic reading."],
      ["Eleanor", "female, british, measured, lower", "A measured British female narrator in her late thirties, slightly lower and richer voice, clear and calm, composed stoic reading."],
      ["Clara", "female, british, measured, slower", "A measured British female narrator in her thirties, clear and calm, slower and more deliberate with longer reflective pauses, cool composure."],
      ["Harriet", "female, british, crisp, authoritative", "A measured British female narrator in her thirties, crisp precise diction, calm and quietly authoritative, cool stoic composure."],
      ["Freya", "female, british, soft, intimate", "A measured British female narrator in her early thirties, soft and intimate yet clear, calm and steady, gentle stoic reflection."],
      ["Margot", "female, british, mature, serene", "A measured British female narrator in her forties, clear, serene and grounded, cool composure, unhurried philosophical reading."],
      ["Sage Ellis", "female, soft, meditative", "A soft, meditative female voice in her forties, calm and unhurried, gentle but steady, contemplative stoic tone."],
      ["Octavia", "female, deep, cinematic", "A deep, velvety female narrator in her forties, cinematic and grave, slow deliberate delivery with powerful pauses."],
    ],
  },
];

async function post(url, body) {
  const res = await fetch(B + url, body instanceof FormData ? { method: "POST", body } : { method: "POST", body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? res.status);
  return json;
}

for (const set of SETS) {
  const dir = path.join(OUT, set.category.toLowerCase().replace(/\s+/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, tags, prompt] of set.voices) {
    if (process.env.ONLY && !process.env.ONLY.split(",").includes(name)) continue;
    const take = await post("/api/tts", { text: set.ref, instruction: prompt, cfgScale: 4, mode: "design" });
    const f = new FormData();
    Object.entries({ name, description: prompt, category: set.category, tags, source: "design", language: "en",
      historyId: take.id, refText: set.ref, designPrompt: prompt }).forEach(([k, v]) => f.set(k, v));
    const voice = await post("/api/voices", f);
    // Showcase: the saved voice reading a new line, lightly directed.
    const show = await post("/api/tts", { text: set.show, voiceId: voice.id, instruction: set.direction, cfgScale: 2, mode: "tts" });
    const wav = Buffer.from(await (await fetch(`${B}/api/history/${show.id}/audio`)).arrayBuffer());
    fs.writeFileSync(path.join(dir, `${name.replace(/\s+/g, "_")}.wav`), wav);
    console.log(`OK ${set.category} / ${name}: ref ${take.duration}s, sample ${show.duration}s`);
  }
}
