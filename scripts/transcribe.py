"""Transcribe a short reference clip with faster-whisper (CPU, int8) -> one JSON line on stdout.

Runs on CPU so it never competes with Breeze TTS for VRAM.
Usage: python transcribe.py clip.wav
"""

import json
import os
import sys

from faster_whisper import WhisperModel

MODEL = os.environ.get("BB_WHISPER_MODEL", "medium.en")


def main() -> None:
    model = WhisperModel(MODEL, device="cpu", compute_type="int8", cpu_threads=os.cpu_count() or 4)
    segments, info = model.transcribe(sys.argv[1], beam_size=5, vad_filter=False)
    text = " ".join(s.text.strip() for s in segments).strip()
    print(json.dumps({"text": text, "language": info.language}))


if __name__ == "__main__":
    main()
