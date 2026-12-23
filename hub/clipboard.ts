/**
 * Appunti condivisi Mac ↔ telefono.
 *
 * Mac → telefono: `cellctl clip-watch` (helper Swift) manda una riga per ogni copia; qui si filtra e si pubblica
 * sullo stream del servizio del telefono (Watcher.java), che mette il testo negli appunti di Android.
 * Telefono → Mac: POST /api/clip scrive negli appunti del Mac.
 * Mac → iPad: Safari non lascia scrivere negli appunti da solo, serve un tocco. "Copia qui" chiede l'ultima copia
 * con GET /api/clip/latest: stesse regole (interruttore, pausa, 2 minuti).
 *
 * Sicurezza: due interruttori spenti di base; niente testo su disco né nel log (in memoria 2 minuti, al più 20
 * copie); salta ciò che i password manager segnano come segreto, le copie fatte mentre è davanti un password manager
 * e i testi che sembrano chiavi o token (copiati dal terminale); limite 64 KiB; niente eco.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG } from "./paths.ts";
import { BadRequest, CliError } from "./gx.ts";
import { ensureHelper } from "./macctl.ts";

const FILE = join(CONFIG, "clip.json");
const BIN = join(homedir(), ".cache/cell-agent/bin/cellctl"); // compilato da macctl.ensureHelper
const MAX = 64 * 1024;
const KEEP_MS = 2 * 60_000;

export type ClipSettings = { fromMac: boolean; toMac: boolean };
export type ClipEvent = { seq: number; text: string; at: number };
export type ClipState = ClipSettings & {
  status: "off" | "on" | "paused" | "denied" | "error";
  pausedUntil: number;
  /** ultima copia dal Mac arrivata al telefono (senza testo: chi guarda la Plancia vede solo quanto e quando) */
  last: { at: number; chars: number } | null;
  lastSkip: string | null;
  error: string | null;
};

// ------------------------------------------------------------------ filtri

/** Segreti che si copiano spesso dal terminale: chiavi API, token, chiavi private, righe TOKEN=… */
const SECRET = [
  /\bsk-[A-Za-z0-9_-]{20,}/, // OpenAI / Anthropic (sk-ant-…)
  /\bgh[pousr]_[A-Za-z0-9]{30,}/, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, // Slack
  /\bAKIA[0-9A-Z]{16}\b/, // AWS
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /^\s*(export\s+)?[A-Z0-9_]*(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY)[A-Z0-9_]*\s*=\s*\S+/m,
];
export const looksSecret = (t: string) => SECRET.some((r) => r.test(t));

/** Le app da cui non si condivide mai quello che copi (password manager, Portachiavi). */
const PRIVATE_APPS = /1password|bitwarden|keepass|keeweb|dashlane|lastpass|enpass|proton pass|strongbox|keychain|accesso portachiavi|passwords|password/i;

async function frontApp(): Promise<string> {
  try {
    const p = Bun.spawn(["/bin/sh", "-c", "lsappinfo info -only name \"$(lsappinfo front)\""], { stdout: "pipe", stderr: "ignore" });
    const out = await new Response(p.stdout).text();
    return out.match(/"([^"]+)"\s*$/m)?.[1] ?? "";
  } catch {
    return "";
  }
}

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

// ------------------------------------------------------------------ stato

let settings: ClipSettings = { fromMac: false, toMac: false };
try {
  if (existsSync(FILE)) settings = { ...settings, ...(JSON.parse(readFileSync(FILE, "utf8")) as Partial<ClipSettings>) };
} catch {
  /* file rovinato: si riparte spenti */
}
const state: Omit<ClipState, keyof ClipSettings | "status"> = { pausedUntil: 0, last: null, lastSkip: null, error: null };
let denied = false;
let events: ClipEvent[] = [];
let seq = 0;
let echo: string | null = null; // sha dell'ultimo testo arrivato dal telefono: se torna dal Mac non si rimanda
const listeners = new Set<(e: ClipEvent) => void>();
const stateListeners = new Set<(s: ClipState) => void>();

export function clipState(): ClipState {
  const paused = state.pausedUntil > Date.now();
  const status = !settings.fromMac && !settings.toMac ? "off" : denied ? "denied" : state.error ? "error" : paused ? "paused" : "on";
  return { ...settings, ...state, status };
}
const changed = () => {
  const s = clipState();
  for (const f of stateListeners) f(s);
};

/** Le copie dal Mac per il telefono (Watcher.java): `since` per riprendere dopo una riconnessione. */
export function onClip(fn: (e: ClipEvent) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export function onClipState(fn: (s: ClipState) => void): () => void {
  stateListeners.add(fn);
  return () => void stateListeners.delete(fn);
}
export function clipSince(lastSeq: number): ClipEvent[] {
  const now = Date.now();
  return events.filter((e) => e.seq > lastSeq && now - e.at < KEEP_MS);
}

/** L'ultima copia ancora buona da dare a chi la chiede (iPad), o perché non c'è. */
export function latestClip(s: { fromMac: boolean; pausedUntil: number }, list: ClipEvent[], now = Date.now()): ClipEvent | string {
  if (!s.fromMac) return "gli appunti dal Mac sono spenti: accendili nel widget";
  if (s.pausedUntil > now) return "gli appunti sono in pausa";
  const e = list[list.length - 1];
  return e && now - e.at < KEEP_MS ? e : "niente di recente: copia di nuovo sul Mac (resta disponibile 2 minuti)";
}

// ------------------------------------------------------------------ l'helper

let helper: ReturnType<typeof Bun.spawn> | null = null;
let restartIn = 1000;

function publish(text: string) {
  const e: ClipEvent = { seq: ++seq, text, at: Date.now() };
  events = [...events.filter((x) => Date.now() - x.at < KEEP_MS), e].slice(-20);
  state.last = { at: e.at, chars: text.length };
  for (const f of listeners) f(e);
  changed();
}

async function onLine(line: string) {
  let o: { ev?: string; text?: string; why?: string; behavior?: number };
  try {
    o = JSON.parse(line);
  } catch {
    return;
  }
  if (o.ev === "access") {
    denied = o.behavior === 3;
    return changed();
  }
  if (o.ev === "skip") {
    state.lastSkip = o.why === "marked" ? "segnato come segreto" : o.why === "large" ? "troppo lungo" : null;
    return changed();
  }
  if (o.ev !== "copy" || typeof o.text !== "string") return;
  const text = o.text;
  if (!settings.fromMac || state.pausedUntil > Date.now() || !text.trim()) return;
  if (echo && sha(text) === echo) return; // è quello che ha appena mandato il telefono
  if (looksSecret(text)) return ((state.lastSkip = "sembra una chiave o un token"), changed());
  if (PRIVATE_APPS.test(await frontApp())) return ((state.lastSkip = "copiato da un password manager"), changed());
  publish(text);
}

let starting: Promise<void> | null = null;
/** Accende il lettore degli appunti (compilandolo la prima volta); una volta sola anche se chiamato più volte. */
function startHelper(): Promise<void> {
  if (helper || !(settings.fromMac || settings.toMac)) return Promise.resolve();
  starting ??= ensureHelper()
    .then(spawnHelper, (e) => {
      state.error = (e as Error).message;
      changed();
    })
    .finally(() => (starting = null));
  return starting;
}

function spawnHelper() {
  if (helper || !(settings.fromMac || settings.toMac)) return;
  const p = Bun.spawn([BIN, "clip-watch"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  helper = p;
  state.error = null;
  changed();
  void (async () => {
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of p.stdout as ReadableStream<Uint8Array>) {
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        void onLine(line);
      }
    }
  })();
  void p.exited.then(() => {
    if (helper !== p) return;
    helper = null;
    if (!(settings.fromMac || settings.toMac)) return;
    // caduto: si riprova con attesa crescente
    state.error = "il lettore degli appunti si è fermato, riparto";
    changed();
    setTimeout(() => void startHelper(), restartIn);
    restartIn = Math.min(60_000, restartIn * 2);
  });
  setTimeout(() => helper === p && (restartIn = 1000), 30_000);
}

function stopHelper() {
  const p = helper;
  helper = null;
  try {
    (p?.stdin as { end?: () => void } | undefined)?.end?.();
    p?.kill();
  } catch {
    /* già chiuso */
  }
  events = [];
}

export function startClipboard() {
  void startHelper();
}

export function setClipSettings(patch: Record<string, unknown>): ClipState {
  if (typeof patch.fromMac === "boolean") settings.fromMac = patch.fromMac;
  if (typeof patch.toMac === "boolean") settings.toMac = patch.toMac;
  if (typeof patch.pauseMin === "number" && Number.isFinite(patch.pauseMin)) state.pausedUntil = patch.pauseMin > 0 ? Date.now() + Math.min(240, patch.pauseMin) * 60_000 : 0;
  mkdirSync(CONFIG, { recursive: true });
  writeFileSync(FILE, JSON.stringify(settings), { mode: 0o600 });
  if (settings.fromMac || settings.toMac) void startHelper();
  else stopHelper();
  if (!settings.fromMac) events = [];
  changed();
  return clipState();
}

/** Il telefono manda un testo agli appunti del Mac. */
export async function writeToMac(text: unknown, concealed = false): Promise<{ ok: true }> {
  if (!settings.toMac) throw new BadRequest("gli appunti verso il Mac sono spenti: accendili nella Plancia");
  if (typeof text !== "string") throw new BadRequest("testo mancante");
  const t = text.replace(/\u0000/g, "");
  if (!t.trim()) throw new BadRequest("testo vuoto");
  if (Buffer.byteLength(t, "utf8") > MAX) throw new BadRequest("troppo lungo (al massimo 64 KB)");
  await startHelper();
  const h = helper;
  if (!h) throw new CliError("il lettore degli appunti del Mac non parte");
  echo = sha(t);
  (h.stdin as { write: (s: string) => void; flush?: () => void }).write(`${JSON.stringify({ op: "write", text: t, concealed })}\n`);
  (h.stdin as { flush?: () => void }).flush?.();
  return { ok: true };
}

// ------------------------------------------------------------------ rotte

const json = (data: unknown, status = 200) => Response.json(data, { status });
let posts: number[] = [];

export async function clipApi(req: Request, url: URL): Promise<Response | null> {
  const p = url.pathname;
  if (!p.startsWith("/api/clip")) return null;
  if (p === "/api/clip/state" && req.method === "GET") return json(clipState());
  if (p === "/api/clip/settings" && req.method === "POST") return json(setClipSettings(((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>));
  if (p === "/api/clip/latest" && req.method === "GET") {
    const e = latestClip({ fromMac: settings.fromMac, pausedUntil: state.pausedUntil }, events);
    if (typeof e === "string") throw new BadRequest(e);
    return Response.json({ text: e.text, at: e.at }, { headers: { "cache-control": "no-store" } });
  }
  if (p === "/api/clip" && req.method === "POST") {
    // al più 5 volte al secondo
    const now = Date.now();
    posts = posts.filter((t) => now - t < 1000);
    if (posts.length >= 5) return json({ error: "troppe richieste" }, 429);
    posts.push(now);
    const raw = await req.text();
    if (raw.length > 512 * 1024) return json({ error: "troppo lungo" }, 413);
    let b: Record<string, unknown>;
    try {
      b = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new BadRequest("JSON non valido");
    }
    return json(await writeToMac(b.text, b.concealed === true));
  }
  return null;
}
