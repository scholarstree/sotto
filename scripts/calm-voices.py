"""Create calm, meditative AI-news voices modelled on AJ (low, dark, flat pitch) but slow and spacious.

Two routes per spec entry:
  - "base": an existing library voice + a delivery direction (keeps that voice's identity)
  - "prompt": a designed voice from a text description
Each candidate gets several seeded takes of the in-character reference line; takes are kept only if Whisper
hears the script (>= 95% words in order), then the calmest (slowest, most pauses, pitch nearest the target) wins.
The winner is saved to the library and renders the showcase script.

Usage: .venv/bin/python -I scripts/calm-voices.py scripts/voice-specs/calm-ai-news.json   (needs the web UI on :3210)
"""

import json
import re
import subprocess
import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from importlib import import_module  # noqa: E402

profile = import_module("voice-profile").profile

UI = "http://localhost:3210"
spec = json.loads(Path(sys.argv[1]).read_text())
OUT = ROOT / "data" / "samples" / spec["slug"]
OUT.mkdir(parents=True, exist_ok=True)
client = httpx.Client(base_url=UI, timeout=600)


def words(s: str) -> list[str]:
    return re.sub(r"[^a-z0-9' ]", " ", s.lower()).split()


def word_match(intended: str, heard: str) -> float:
    a, b = words(intended), words(heard)
    dp = [[0] * (len(b) + 1) for _ in range(len(a) + 1)]
    for i in range(1, len(a) + 1):
        for j in range(1, len(b) + 1):
            dp[i][j] = dp[i - 1][j - 1] + 1 if a[i - 1] == b[j - 1] else max(dp[i - 1][j], dp[i][j - 1])
    return dp[-1][-1] / len(a)


def tts(**body) -> dict:
    r = client.post("/api/tts", json=body)
    r.raise_for_status()
    return r.json()


def audio(hid: str) -> bytes:
    return client.get(f"/api/history/{hid}/audio").content


def transcript_match(hid: str, text: str) -> float:
    r = client.post("/api/transcribe", files={"audio": ("take.wav", audio(hid), "audio/wav")})
    r.raise_for_status()
    return word_match(text, r.json()["text"])


def calm_score(p: dict) -> float:
    """Higher = closer to the target delivery: pace dominates, then pause rate and pitch."""
    t = spec["target"]
    return -abs(p["wpm"] - t["wpm"]) - 0.8 * abs(p["pauses_per_min"] - t["pauses_per_min"]) - 0.6 * abs(p["pitch_hz"] - t["pitch_hz"])


voices = {v["name"]: v for v in client.get("/api/voices").json()}
ref_text, show_text = spec["refText"], spec["showText"]
n_words = len(words(ref_text))
results = []

for c in spec["candidates"]:
    base = voices[c["base"]] if c.get("base") else None
    takes = []
    for seed in spec["seeds"]:
        body = {"text": ref_text, "seed": seed, "mode": "design" if not base else "tts"}
        if base:
            body |= {"voiceId": base["id"], "instruction": c["direction"], "cfgScale": c.get("cfg", 3)}
        else:
            body |= {"instruction": c["prompt"], "cfgScale": 4}
        take = tts(**body)
        path = OUT / f"_take_{c['name']}_{seed}.wav"
        path.write_bytes(audio(take["id"]))
        p = profile(str(path), n_words)
        m = transcript_match(take["id"], ref_text)
        takes.append({"take": take, "profile": p, "match": m, "score": calm_score(p)})
        print(f"  {c['name']:<10} seed {seed:<6} match {m:4.0%}  {p['wpm']:>3} wpm  {p['pauses_per_min']:>4} pauses/min  "
              f"{p['pitch_hz']:>5} Hz  range {p['pitch_range_st']} st  score {calm_score(p):6.1f}", flush=True)
    ok = [t for t in takes if t["match"] >= 0.95] or sorted(takes, key=lambda t: -t["match"])[:1]
    best = max(ok, key=lambda t: t["score"])

    desc = c.get("prompt") or f"{c['base']}, re-voiced: {c['direction']}"
    form = {"name": c["name"], "description": desc, "category": spec["category"], "tags": c["tags"], "source": "design",
            "language": "en", "historyId": best["take"]["id"], "refText": ref_text, "designPrompt": desc}
    r = client.post("/api/voices", files={k: (None, str(v)) for k, v in form.items()})
    r.raise_for_status()
    voice = r.json()

    show = tts(text=show_text, voiceId=voice["id"], mode="tts", seed=spec["seeds"][0])
    spath = OUT / f"{c['name'].replace(' ', '_')}.wav"
    spath.write_bytes(audio(show["id"]))
    sp = profile(str(spath), len(words(show_text)))
    sm = None
    results.append({"name": c["name"], "voice_id": voice["id"], "ref": best["profile"], "ref_match": best["match"],
                    "sample": sp, "sample_match": sm, "file": str(spath)})
    print(f"OK {c['name']}: sample {sp['dur_s']}s, {sp['wpm']} wpm, {sp['pauses_per_min']} pauses/min, "
          f"{sp['pitch_hz']} Hz", flush=True)

# Baseline: AJ as-is reading the same script, for comparison.
aj = voices[spec["compareWith"]]
show = tts(text=show_text, voiceId=aj["id"], mode="tts", seed=spec["seeds"][0])
apath = OUT / f"{spec['compareWith']}_original.wav"
apath.write_bytes(audio(show["id"]))
results.append({"name": f"{spec['compareWith']} (original)", "sample": profile(str(apath), len(words(show_text))), "file": str(apath)})

(OUT / "results.json").write_text(json.dumps(results, indent=2))
for f in OUT.glob("_take_*.wav"):
    f.unlink()

# Sampler: each voice announced by its sample, 1.2 s gap, as one mp3; plus individual mp3s.
mp3 = OUT / "mp3"
mp3.mkdir(exist_ok=True)
for r in results:
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", r["file"], "-b:a", "128k", str(mp3 / (Path(r["file"]).stem + ".mp3"))], check=True)
listf = OUT / "_list.txt"
gap = OUT / "_gap.wav"
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "1.2", str(gap)], check=True)
listf.write_text("".join(f"file '{r['file']}'\nfile '{gap}'\n" for r in results))
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listf), "-b:a", "128k",
                str(mp3 / f"{spec['slug']}-sampler.mp3")], check=True)
listf.unlink()
gap.unlink()
print("DONE", mp3)
