/**
 * Invio programmato: un messaggio scritto sul telefono che l'hub manda più tardi.
 *
 * Il "Delayed Send" di Ghostex preme solo Invio nel terminale (senza un testo da mandare), quindi qui è l'hub a tenere
 * il messaggio: a un'ora precisa, oppure quando tutti gli agenti del progetto hanno finito (fermi da 10 s).
 * Sta in ~/.config/cell-agent/scheduled.json (sopravvive ai riavvii dell'hub). Se l'hub era spento all'ora giusta,
 * il messaggio parte al riavvio solo se è in ritardo di meno di 30 minuti; altrimenti resta "perso" e lo decidi tu.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "./paths.ts";
import { sendMessage } from "./chat.ts";
import { BadRequest } from "./gx.ts";
import { inventory } from "./inventory.ts";

export type Scheduled = {
  id: string;
  sessionId: string;
  projectId: string;
  text: string;
  /** quando mandarlo (ms) oppure "quando tutti gli agenti del progetto hanno finito" */
  at: number | null;
  when: "time" | "all-idle";
  createdAt: number;
  state: "waiting" | "sending" | "sent" | "failed" | "missed";
  error?: string;
  sentAt?: number;
};

const DIR = CONFIG;
const FILE = join(DIR, "scheduled.json");
const MAX_DELAY = 7 * 24 * 3600_000;
const GRACE = 30 * 60_000;
const IDLE_FOR = 10_000;

let items: Scheduled[] = load();
let idleSince: Record<string, number> = {};

function load(): Scheduled[] {
  try {
    return existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Scheduled[]) : [];
  } catch {
    return [];
  }
}
function save() {
  mkdirSync(DIR, { recursive: true });
  // si tengono gli ultimi 50 già mandati/persi, per vederli nella lista
  const done = items.filter((s) => s.state !== "waiting" && s.state !== "sending").slice(-50);
  items = [...items.filter((s) => s.state === "waiting" || s.state === "sending"), ...done];
  writeFileSync(FILE, JSON.stringify(items, null, 2), { mode: 0o600 });
  chmodSync(FILE, 0o600);
}

export function listScheduled(sessionId?: string) {
  return items.filter((s) => !sessionId || s.sessionId === sessionId).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}

export async function schedule(sessionId: string, b: { text?: unknown; delayMs?: unknown; at?: unknown; when?: unknown }) {
  const text = String(b.text ?? "").trim();
  if (!text) throw new BadRequest("testo vuoto");
  if (text.length > 20_000) throw new BadRequest("messaggio troppo lungo");
  const s = (await inventory()).sessions.find((x) => x.id === sessionId);
  if (!s) throw new BadRequest("sessione non trovata");
  let at: number | null = null;
  let when: Scheduled["when"] = "time";
  if (b.when === "all-idle") when = "all-idle";
  else {
    at = b.at != null ? Number(b.at) : Date.now() + Number(b.delayMs);
    if (!Number.isFinite(at) || at < Date.now() + 30_000) throw new BadRequest("scegli un momento almeno fra un minuto");
    if (at > Date.now() + MAX_DELAY) throw new BadRequest("al massimo fra 7 giorni");
  }
  const item: Scheduled = { id: crypto.randomUUID(), sessionId, projectId: s.projectId, text, at, when, createdAt: Date.now(), state: "waiting" };
  items.push(item);
  save();
  return item;
}

export function cancelScheduled(id: unknown) {
  const s = items.find((x) => x.id === id);
  if (!s) throw new BadRequest("messaggio programmato non trovato");
  if (s.state === "sending") throw new BadRequest("lo sto già mandando");
  items = items.filter((x) => x.id !== id);
  save();
  return { ok: true };
}

async function fire(s: Scheduled) {
  s.state = "sending";
  save();
  try {
    await sendMessage(s.sessionId, { text: s.text, mode: "send" }, s.projectId);
    s.state = "sent";
    s.sentAt = Date.now();
  } catch (e) {
    s.state = "failed";
    s.error = e instanceof Error ? e.message : String(e);
  }
  save();
}

/** Ogni 15 s: messaggi arrivati all'ora, o progetti con tutti gli agenti fermi. */
export function startScheduler() {
  // all'avvio: quelli rimasti "sending" (hub fermato a metà) tornano in attesa; quelli troppo in ritardo sono persi
  for (const s of items) {
    if (s.state === "sending") s.state = "waiting";
    if (s.state === "waiting" && s.when === "time" && s.at != null && s.at < Date.now() - GRACE) {
      s.state = "missed";
      s.error = "l'hub era spento all'ora giusta";
    }
  }
  save();
  const tick = async () => {
    const waiting = items.filter((s) => s.state === "waiting");
    if (!waiting.length) return;
    const inv = await inventory().catch(() => null);
    const now = Date.now();
    for (const s of waiting) {
      if (s.when === "time" && s.at != null && s.at <= now) await fire(s);
      else if (s.when === "all-idle" && inv) {
        const busy = inv.sessions.some((x) => x.projectId === s.projectId && x.indicator === "working");
        if (busy) delete idleSince[s.projectId];
        else {
          idleSince[s.projectId] ??= now;
          if (now - idleSince[s.projectId] >= IDLE_FOR) await fire(s);
        }
      }
    }
  };
  setInterval(() => tick().catch(() => {}), 15_000);
}
