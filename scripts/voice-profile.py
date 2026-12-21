"""Measure the prosody of one or more voice clips: pitch, pitch movement, pace, pauses, loudness dynamics, brightness.

Usage: .venv/bin/python scripts/voice-profile.py <name=path.wav[:words]> ...   (words = transcript word count, for pace)
Prints a table; --json for machine-readable output.
"""

import json
import sys

import librosa
import numpy as np


def profile(path: str, words: int | None = None) -> dict:
    y, sr = librosa.load(path, sr=24000, mono=True)
    dur = len(y) / sr

    f0, voiced, _ = librosa.pyin(y, fmin=60, fmax=400, sr=sr, frame_length=1024)
    f0 = f0[voiced & ~np.isnan(f0)]
    semis = 12 * np.log2(f0 / np.median(f0))

    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=256)[0]
    db = 20 * np.log10(rms + 1e-9)
    speech = db > (db.max() - 35)
    # pauses: silent runs >= 250 ms
    hop_s = 256 / sr
    runs, cur = [], 0
    for s in speech:
        if not s:
            cur += 1
        else:
            if cur * hop_s >= 0.25:
                runs.append(cur * hop_s)
            cur = 0
    speech_time = speech.sum() * hop_s

    cent = librosa.feature.spectral_centroid(y=y, sr=sr)[0]
    return {
        "dur_s": round(dur, 1),
        "pitch_hz": round(float(np.median(f0)), 1),
        "pitch_range_st": round(float(np.percentile(semis, 95) - np.percentile(semis, 5)), 1),
        "pitch_sd_st": round(float(np.std(semis)), 2),
        "wpm": round(words / dur * 60) if words else None,
        "pauses_per_min": round(len(runs) / dur * 60, 1),
        "pause_pct": round(100 * (1 - speech_time / dur), 1),
        "loud_sd_db": round(float(np.std(db[speech])), 1),
        "brightness_hz": round(float(np.median(cent[speech[: len(cent)]])), 0),
    }


if __name__ == "__main__":
    as_json = "--json" in sys.argv
    rows = {}
    for arg in [a for a in sys.argv[1:] if a != "--json"]:
        name, rest = arg.split("=", 1)
        path, _, words = rest.partition(":")
        rows[name] = profile(path, int(words) if words else None)
    if as_json:
        print(json.dumps(rows, indent=2))
    else:
        cols = list(next(iter(rows.values())).keys())
        print(f"{'voice':<18}" + "".join(f"{c:>15}" for c in cols))
        for n, r in rows.items():
            print(f"{n:<18}" + "".join(f"{str(r[c]):>15}" for c in cols))
