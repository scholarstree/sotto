#!/usr/bin/env bash
# Start the Sotto music engine (Stable Audio 3) on 127.0.0.1:${BB_MUSIC_PORT:-7880}.
#
# It runs with the Python of a Stable Audio 3 install, which also needs fastapi and uvicorn:
#   git clone https://github.com/Stability-AI/stable-audio-3 && cd stable-audio-3
#   uv sync && uv pip install fastapi uvicorn
# Point SA3_DIR at that folder (default: ~/stable-audio-3).
#
#   BB_MUSIC_MODEL=auto         medium on the GPU if memory allows, else small-music on the CPU (default)
#   BB_MUSIC_MODEL=medium       GPU only
#   BB_MUSIC_MODEL=small-music  CPU only
# The model loads on the first request and unloads after BB_MUSIC_IDLE_UNLOAD_S idle seconds (300).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
SA3_DIR="${SA3_DIR:-$HOME/stable-audio-3}"
PY="${SA3_PYTHON:-$SA3_DIR/.venv/bin/python}"
if [[ ! -x "$PY" ]]; then
  echo "No Python at $PY. Install Stable Audio 3 and set SA3_DIR (see the comments in this script)." >&2
  exit 1
fi
exec "$PY" "$ROOT/music/server.py"
