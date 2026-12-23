#!/bin/bash
# Per lavorare all'interfaccia: Vite con ricarica automatica su http://localhost:5173, e l'hub se non è già acceso.
# Vite parla con l'hub con la chiave di questo Mac (shell/web/vite.config.ts). Ctrl-C chiude quello che ha avviato.
# Sul telefono, col cavo: shell/android/build.sh dev
set -euo pipefail
cd "$(dirname "$0")/.."

if ! curl -sf -m 2 "http://127.0.0.1:${HUB_PORT:-8787}/api/health" >/dev/null; then
  bun hub/server.ts &
  trap "kill $! 2>/dev/null" EXIT
  sleep 2
fi
cd shell/web && bun run dev
