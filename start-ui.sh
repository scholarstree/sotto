#!/usr/bin/env bash
# Start the Sotto Voice Studio web UI.
#   ./start-ui.sh            production build (no file watchers; rebuilds if the source changed)
#   UI_DEV=1 ./start-ui.sh   next dev with hot reload (needs free inotify watches)
set -euo pipefail
cd "$(dirname "$0")/web"
PORT="${UI_PORT:-3210}"
if [[ "${UI_DEV:-0}" == "1" ]]; then
  exec npm run dev -- --hostname 0.0.0.0 --port "$PORT"
fi
# Rebuild when there is no build yet or any source/config file is newer than it.
if [[ ! -f .next/BUILD_ID ]] || [[ -n "$(find src public next.config.ts package.json -newer .next/BUILD_ID -print -quit 2>/dev/null)" ]]; then
  npx next build
fi
exec npx next start --hostname 0.0.0.0 --port "$PORT"
