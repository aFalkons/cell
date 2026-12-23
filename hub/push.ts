/**
 * Webhook per la Plancia: script, CI, hook di Claude Code mandano valori e notifiche al telefono.
 *
 *   curl -d 'Build finita' localhost:8787/api/notify                     → notifica nella casella (widget Notifiche)
 *   curl -d '{"title":"CI","text":"verde","level":"ok"}' …/api/notify    → con titolo e livello (info, ok, warn, err)
 *   curl -d 42 localhost:8787/api/push/visite                            → valore "visite" (widget Valore)
 *   curl -d '{"value":"3,2 s","sub":"build","color":"#4ade80"}' …/api/push/build
 *   curl -X POST localhost:8787/api/goto/agents                          → la Plancia passa a quella sezione
 *
 * Da questo Mac non serve il token (come il resto dell'hub); da fuori sì. Valori e casella stanno in
 * ~/.config/cell-agent/push.json (al più 50 notifiche e 100 valori): sopravvivono a un riavvio dell'hub.
 * Il telefono li riceve dallo stream /api/push/stream.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG } from "./paths.ts";
import { BadRequest } from "./gx.ts";

const FILE = join(CONFIG, "push.json");
/** Dove si salva (i test lo spostano in una cartella temporanea, così non toccano la casella vera). */
export const store = { file: FILE };
const LEVELS = ["info", "ok", "warn", "err"] as const;
const SECTIONS = ["home", "agents", "deck", "music", "today"] as const;

export type Note = { id: string; title: string; text: string; level: (typeof LEVELS)[number]; at: number };
export type Value = { value: string; sub?: string; color?: string; at: number };
type Saved = { notes: Note[]; values: Record<string, Value> };

let saved: Saved = { notes: [], values: {} };
try {
  if (existsSync(FILE)) saved = { notes: [], values: {}, ...(JSON.parse(readFileSync(FILE, "utf8")) as Partial<Saved>) };
} catch {
  /* file rovinato: si riparte vuoti */
}
let writeTimer: ReturnType<typeof setTimeout> | undefined;
function persist() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    mkdirSync(dirname(store.file), { recursive: true });
    writeFileSync(`${store.file}.tmp`, JSON.stringify(saved), { mode: 0o600 });
    renameSync(`${store.file}.tmp`, store.file);
  }, 300);
}

type Ev = { type: "notify" | "push" | "goto" | "clear"; data: unknown };
const subs = new Set<(e: Ev) => void>();
const emit = (e: Ev) => subs.forEach((f) => f(e));

/** Il corpo può essere testo semplice o JSON: `curl -d 42` funziona come `-d '{"value":42}'`. */
async function payload(req: Request): Promise<Record<string, unknown>> {
  const raw = (await req.text()).slice(0, 20_000);
  const t = raw.trim();
  if (t.startsWith("{")) {
    try {
      return JSON.parse(t) as Record<string, unknown>;
    } catch {
      throw new BadRequest("JSON non valido");
    }
  }
  return { text: t, value: t };
}
const clip = (v: unknown, n: number) => (v == null ? "" : String(v).trim().slice(0, n));

export function addNote(b: Record<string, unknown>): Note {
  const text = clip(b.text ?? b.message ?? b.body, 1000);
  const title = clip(b.title, 120);
  if (!text && !title) throw new BadRequest("notifica vuota");
  const level = (LEVELS as readonly string[]).includes(String(b.level)) ? (b.level as Note["level"]) : "info";
  const n: Note = { id: crypto.randomUUID().slice(0, 8), title, text, level, at: Date.now() };
  saved.notes = [n, ...saved.notes].slice(0, 50);
  persist();
  emit({ type: "notify", data: n });
  return n;
}

export function setValue(key: string, b: Record<string, unknown>): Value {
  if (!/^[\w.-]{1,40}$/.test(key)) throw new BadRequest("chiave non valida (lettere, numeri, . _ -)");
  const v: Value = { value: clip(b.value ?? b.text, 200), at: Date.now() };
  if (b.sub) v.sub = clip(b.sub, 120);
  if (typeof b.color === "string" && /^#[0-9a-f]{6}$/i.test(b.color)) v.color = b.color;
  saved.values[key] = v;
  const keys = Object.keys(saved.values);
  if (keys.length > 100) delete saved.values[keys.sort((a, c) => saved.values[a].at - saved.values[c].at)[0]];
  persist();
  emit({ type: "push", data: { key, ...v } });
  return v;
}

function stream(req: Request): Response {
  const enc = new TextEncoder();
  let off = () => {};
  let beat: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream({
    start(ctrl) {
      const send = (event: string, data: unknown) => {
        try {
          ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          stop();
        }
      };
      const stop = () => {
        off();
        clearInterval(beat);
      };
      send("state", saved);
      const f = (e: Ev) => send(e.type, e.data);
      subs.add(f);
      off = () => subs.delete(f);
      beat = setInterval(() => send("beat", {}), 25_000);
      req.signal.addEventListener("abort", stop);
    },
    cancel() {
      off();
      clearInterval(beat);
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
}

const json = (data: unknown, status = 200) => Response.json(data, { status });

export async function pushApi(req: Request, url: URL): Promise<Response | null> {
  const p = url.pathname;
  if (p === "/api/push/stream" && req.method === "GET") return stream(req);
  if (p === "/api/notify" && req.method === "POST") return json(addNote(await payload(req)));
  if (p === "/api/notify" && req.method === "GET") return json(saved.notes);
  if (p === "/api/notify/clear" && req.method === "POST") {
    const id = clip(((await payload(req)) as { id?: unknown }).id, 20);
    saved.notes = id ? saved.notes.filter((n) => n.id !== id) : [];
    persist();
    emit({ type: "clear", data: { id: id || null } });
    return json({ ok: true });
  }
  if (p === "/api/push" && req.method === "GET") return json(saved.values);
  const k = p.match(/^\/api\/push\/([^/]+)$/);
  if (k && k[1] !== "stream" && req.method === "POST") return json(setValue(decodeURIComponent(k[1]), await payload(req)));
  const g = p.match(/^\/api\/goto\/(\w+)$/);
  if (g && req.method === "POST") {
    if (!(SECTIONS as readonly string[]).includes(g[1])) throw new BadRequest(`sezione: ${SECTIONS.join(", ")}`);
    emit({ type: "goto", data: { section: g[1] } });
    return json({ ok: true });
  }
  return null;
}
