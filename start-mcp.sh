#!/usr/bin/env bash
# Sotto MCP server on 127.0.0.1:48765 (local mode unless mcp/.env configures GitHub OAuth).
set -euo pipefail
cd "$(dirname "$0")/mcp"
exec .venv/bin/python -u server.py
