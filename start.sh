#!/usr/bin/env bash
# Invoice app local server (use 8080 so maintenance app can keep 8000)
cd "$(dirname "$0")"
PORT="${PORT:-8080}"
echo "OmniParse Invoice Extractor → http://localhost:${PORT}"
exec python3 -m http.server "$PORT"
