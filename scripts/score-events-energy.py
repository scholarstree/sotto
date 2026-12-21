"""For each tagged take in data/bench/events: how much *sound* precedes the first word.
'voiced' = seconds of 20 ms frames louder than -35 dBFS before speech starts (silence/breaths
fall below it; laughs and coughs don't)."""
import json, sys
from collections import defaultdict
from pathlib import Path
import numpy as np, soundfile as sf
from faster_whisper import WhisperModel

d = Path(sys.argv[1] if len(sys.argv) > 1 else "data/bench/events")
rows = json.load(open(d / "manifest.json"))
m = WhisperModel("medium.en", device="cpu", compute_type="int8")
agg = defaultdict(list)
for r in rows:
    if r["tag"] == "none": continue
    segs, _ = m.transcribe(str(d / r["file"]), word_timestamps=True)
    words = [w for s in segs for w in s.words]
    t0 = words[0].start if words else 0.0
    wav, sr = sf.read(d / r["file"])
    pre = wav[: int(max(t0 - 0.05, 0) * sr)]
    n = 480
    frames = pre[: len(pre) // n * n].reshape(-1, n) if len(pre) >= n else np.zeros((0, n))
    db = 20 * np.log10(np.sqrt((frames ** 2).mean(1)) + 1e-9) if len(frames) else np.array([])
    voiced = float((db > -35).sum() * n / sr)
    agg[(r["engine"], r["cfg"], r["tag"])].append(voiced)
print("seconds of audible sound before the first word (3 seeds each)")
for k in sorted(agg):
    v = agg[k]
    print(f"{k[0]:5} cfg {k[1]:<4} {k[2]:8} " + "  ".join(f"{x:4.2f}" for x in v) + f"   fired(>0.25s) {sum(x > 0.25 for x in v)}/3")
