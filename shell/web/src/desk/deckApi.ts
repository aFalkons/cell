// Tasti della Plancia: tipi e chiamate all'hub (hub/deck.ts, stessi tipi).
import { useCallback, useEffect, useState } from "react";

export const COLS = 6;
export const ROWS = 3;
export const SLOTS = COLS * ROWS;

export type KeyIcon = { kind: "app"; bundleId: string } | { kind: "symbol"; name: string } | { kind: "emoji"; text: string };
export type Action =
  | { type: "app"; bundleId: string; name: string }
  | { type: "url"; url: string }
  | { type: "shortcut"; name: string }
  | { type: "command"; command: string; cwd?: string }
  | { type: "media"; what: "toggle" | "next" | "previous" | "shuffle" | "repeat" | "back15" | "skip15" }
  | { type: "volume"; what: "up" | "down" | "mute" | "panic" }
  | { type: "mic" }
  | { type: "system"; what: "displaySleep" | "sleep" | "lock" | "mission" | "expose" | "desktop" | "launchpad" }
  | { type: "brightness"; what: "up" | "down" }
  | { type: "agent-new"; projectId: string; agentId: string }
  | { type: "agent-prompt"; sessionId: string; text: string; mode: "send" | "queue" }
  | { type: "page"; pageId: string };
export type Key = { id: string; kind?: "key"; label: string; icon: KeyIcon; color?: string; pattern?: string; action: Action; hold?: boolean };
/** Un widget sulla griglia: il tipo dice cosa mostra (desk/widgets.tsx), le opzioni come. */
export type Widget = { id: string; kind: "widget"; widget: string; options?: Record<string, string | number | boolean>; color?: string };
/** Posizione sulla griglia 6 × 3 della pagina: colonna, riga (da 0), larghezza, altezza. */
export type Cell = { x: number; y: number; w: number; h: number };
export type KeyItem = Key & Cell;
export type WidgetItem = Widget & Cell;
export type Item = KeyItem | WidgetItem;
export type Page = { id: string; name: string; items: Item[] };
export type Deck = { version: 2; pages: Page[] };

export const isWidget = (it: Item): it is WidgetItem => it.kind === "widget";

/** Le celle occupate della pagina (indice = riga × 6 + colonna), escluso eventualmente un elemento. */
export function occupied(items: Item[], except?: string): Set<number> {
  const s = new Set<number>();
  for (const it of items) {
    if (it.id === except) continue;
    for (let dy = 0; dy < it.h; dy++) for (let dx = 0; dx < it.w; dx++) s.add((it.y + dy) * COLS + it.x + dx);
  }
  return s;
}

/** Un rettangolo sta in pagina senza toccare celle occupate? */
export function fits(taken: Set<number>, c: Cell): boolean {
  if (c.x < 0 || c.y < 0 || c.x + c.w > COLS || c.y + c.h > ROWS) return false;
  for (let dy = 0; dy < c.h; dy++) for (let dx = 0; dx < c.w; dx++) if (taken.has((c.y + dy) * COLS + c.x + dx)) return false;
  return true;
}
export type RunResult = { ok: boolean; message: string; output?: string; running?: boolean };
export type MacApp = { name: string; bundleId: string };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(d.error ?? `l'hub ha risposto ${r.status}`);
  return d;
}
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const deckApi = {
  get: () => call<Deck>("/api/deck"),
  save: (d: Deck) => call<Deck>("/api/deck", send("PUT", d)),
  run: (pageId: string, keyId: string) => call<RunResult>("/api/deck/run", send("POST", { pageId, keyId })),
  apps: () => call<MacApp[]>("/api/deck/apps"),
  shortcuts: () => call<string[]>("/api/deck/shortcuts"),
};
export const appIconUrl = (bundleId: string) => `/api/deck/icon?bundle=${encodeURIComponent(bundleId)}`;

// una copia sola per Home e Tasti: si modifica in un posto e l'altro la vede subito
let shared: Deck | null = null;
const subs = new Set<(d: Deck | null) => void>();
/** La copia più recente della configurazione (anche fuori da React: i widget salvano partendo da questa). */
export const latestDeck = () => shared;
const publish = (d: Deck | null) => {
  shared = d;
  for (const fn of subs) fn(d);
};

/** La configurazione dei tasti: caricata dall'hub una volta, salvata a ogni modifica (ottimista). */
export function useDeck() {
  const [deck, setDeck] = useState<Deck | null>(shared);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    subs.add(setDeck);
    if (!shared)
      deckApi.get().then(
        (d) => (publish(d), setError(null)),
        (e) => setError(e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message),
      );
    return () => void subs.delete(setDeck);
  }, []);
  /** Applica la modifica subito; se l'hub la rifiuta torna com'era e rilancia l'errore. */
  const update = useCallback(async (next: Deck) => {
    const before = shared;
    publish(next);
    try {
      publish(await deckApi.save(next));
    } catch (e) {
      publish(before);
      throw e;
    }
  }, []);
  return { deck, error, update };
}

export const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;

/** Colori dei tasti: pochi e ben distinti, leggibili sul tema scuro. */
export const KEY_COLORS = ["#5ec8f2", "#7c8cff", "#c084fc", "#ff7eb6", "#ff6b6b", "#ffb14e", "#facc15", "#4ade80"];
