#!/usr/bin/env bash
# Start every engine listed in an engines file side by side (each on its own port).
# Usage: ./start-compare.sh [engines.json]   (engines.all.json = lite + q8 + q4 for the Compare page;
# copy it over engines.json to make the app use all of them)
# Engines already listening are left alone. Logs: logs/engine-<id>.log
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
python3 -c 'import json;[print(e["id"],e["mode"],e["url"].rsplit(":",1)[1]) for e in json.load(open(__import__("sys").argv[1]))]' "${1:-engines.json}" |
while read -r id mode port; do
  if ss -Hltn "( sport = :$port )" | grep -q .; then
    echo "$id: already running on :$port"
  else
    echo "$id: starting MODE=$mode on :$port"
    MODE="$mode" BREEZE_PORT="$port" setsid nohup ./start-engine.sh > "logs/engine-$id.log" 2>&1 < /dev/null &
  fi
done
