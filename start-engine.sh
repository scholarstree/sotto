#!/usr/bin/env bash
# Start the Breeze TTS 2 engine on 127.0.0.1:${BREEZE_PORT:-7860}. All modes speak the same HTTP API.
#
#   MODE=fast  (default) official PyTorch, all CUDA graphs     ~19.6 GB  TTFA ~0.1 s      ~2x realtime
#   MODE=lite  official PyTorch, decode-loop graphs only        ~9.6 GB  TTFA ~0.1 s      ~2x realtime
#   MODE=eager official PyTorch, no graphs                      not benchmarked; slower than realtime
#   MODE=q8    Breeze-TTS-2.cpp, GGUF Q8_0 (Vulkan)             ~4.4 GB  TTFA 0.25-0.8 s  ~1.6-2.2x realtime
#   MODE=q4    Breeze-TTS-2.cpp, GGUF Q4_K (Vulkan)             ~3.4 GB  TTFA 0.26-0.8 s  ~1.6-2.3x realtime
# Peak VRAM measured on an RTX 3090; see docs/benchmarks/*.json (scripts/bench-engine.mjs).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
PORT="${BREEZE_PORT:-7860}"
MODE="${MODE:-fast}"
[[ "${FAST:-}" == "0" ]] && MODE=eager   # backwards compatible

# Neither server can bind while sockets from a previous engine on this port linger in
# TIME_WAIT (e.g. right after switching modes). Wait them out, up to ~60 s.
for _ in $(seq 1 60); do
  [[ -z "$(ss -Htan state time-wait "( sport = :$PORT )" 2>/dev/null)" ]] && break
  sleep 1
done

case "$MODE" in
  fast|lite|eager)
    cd "$ROOT/breeze-tts"
    ARGS=()
    [[ "$MODE" == "fast" ]] && ARGS+=(--fast-all)
    [[ "$MODE" == "lite" ]] && ARGS+=(--fast-backbone-decode --fast-depth-decoder --fast-codec)
    exec "$ROOT/.venv/bin/python" -m breeze_infer.api "$ROOT/models/breeze-tts-2" \
      --host 127.0.0.1 --port "$PORT" "${ARGS[@]}"
    ;;
  q8|q4)
    BIN="$ROOT/engines/breeze-cpp/dist/breeze-tts-2-v0.1.0-linux-x64-vulkan"
    GGUF="$ROOT/models/breeze-gguf/breeze-tts-2-$([[ "$MODE" == q8 ]] && echo q8_0 || echo q4_k).gguf"
    cd "$ROOT/engines/breeze-cpp"
    LD_LIBRARY_PATH="$BIN" exec "$BIN/breeze-server" "$GGUF" --host 127.0.0.1 --port "$PORT" \
      --ws-port -1 --voices-dir voices
    ;;
  *) echo "Unknown MODE '$MODE' (fast | lite | eager | q8 | q4)"; exit 1 ;;
esac
