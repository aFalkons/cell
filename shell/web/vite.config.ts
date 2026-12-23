import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In sviluppo Vite inoltra /api all'hub, stream SSE e terminale compresi, con la chiave del Mac (hub/access.ts): così
// http://localhost:5173 funziona senza collegare il browser. Vite ascolta solo su localhost, e le richieste di altri siti
// le rifiuta comunque l'hub. base "./": la build funziona anche servita dall'hub o da dentro l'APK.
const key = join(homedir(), ".config/cell-agent/mac-key");
const headers = existsSync(key) ? { authorization: `Bearer ${readFileSync(key, "utf8").trim()}` } : undefined;

export default defineConfig({
  plugins: [react()],
  base: "./",
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: false, ws: true, headers } },
  },
});
