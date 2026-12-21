"""Score data/bench/events: an event 'fired' if speech starts >= 0.4 s later than the untagged
control with the same engine/cfg/seed (events are placed at the start of the line)."""
import json, sys
from collections import defaultdict
from pathlib import Path
from faster_whisper import WhisperModel

d = Path(sys.argv[1] if len(sys.argv) > 1 else "data/bench/events")
rows = json.load(open(d / "manifest.json"))
m = WhisperModel("medium.en", device="cpu", compute_type="int8")
start = {}
for r in rows:
    segs, _ = m.transcribe(str(d / r["file"]), word_timestamps=True)
    words = [w for s in segs for w in s.words]
    start[r["file"]] = words[0].start if words else 0.0
ctrl = {(r["engine"], r["cfg"], r["seed"]): start[r["file"]] for r in rows if r["tag"] == "none"}
fired = defaultdict(lambda: [0, 0])
for r in rows:
    if r["tag"] == "none": continue
    k = (r["engine"], r["cfg"], r["seed"])
    if k not in ctrl: continue
    key = (r["engine"], r["cfg"], r["tag"])
    fired[key][1] += 1
    fired[key][0] += start[r["file"]] - ctrl[k] >= 0.4
print(f"{'engine':6} {'cfg':>4}  " + "  ".join(f"{t:>8}" for t in ["(laugh)", "[laugh]", "(cough)", "[cough]"]))
for eng, cfg in sorted({(e, c) for e, c, _ in fired}):
    print(f"{eng:6} {cfg:>4}  " + "  ".join(f"{fired[(eng, cfg, t)][0]}/{fired[(eng, cfg, t)][1]:<6}".rjust(8) for t in ["(laugh)", "[laugh]", "(cough)", "[cough]"]))
