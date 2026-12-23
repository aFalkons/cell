// Webhook dal Mac (hub/push.ts): valori, casella delle notifiche e "vai a sezione", su uno stream solo.
import { useEffect, useSyncExternalStore } from "react";
import { liveStream } from "../liveStream";

export type Note = { id: string; title: string; text: string; level: "info" | "ok" | "warn" | "err"; at: number };
export type Value = { value: string; sub?: string; color?: string; at: number };
type State = { notes: Note[]; values: Record<string, Value>; online: boolean };

let state: State = { notes: [], values: {}, online: false };
const subs = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
};
type Ev = { type: "notify"; note: Note } | { type: "goto"; section: string };
const evSubs = new Set<(e: Ev) => void>();

let stop: (() => void) | null = null;
let users = 0;
function open() {
  if (stop) return;
  // a ogni connessione (anche quelle che liveStream riapre) l'hub rimanda "state" per intero
  stop = liveStream("/api/push/stream", (es) => wire(es));
}
function wire(es: EventSource) {
  es.addEventListener("state", (e) => {
    const d = JSON.parse((e as MessageEvent).data) as { notes: Note[]; values: Record<string, Value> };
    set({ notes: d.notes, values: d.values, online: true });
  });
  es.addEventListener("notify", (e) => {
    const n = JSON.parse((e as MessageEvent).data) as Note;
    set({ notes: [n, ...state.notes].slice(0, 50) });
    evSubs.forEach((f) => f({ type: "notify", note: n }));
  });
  es.addEventListener("push", (e) => {
    const { key, ...v } = JSON.parse((e as MessageEvent).data) as Value & { key: string };
    set({ values: { ...state.values, [key]: v } });
  });
  es.addEventListener("clear", (e) => {
    const { id } = JSON.parse((e as MessageEvent).data) as { id: string | null };
    set({ notes: id ? state.notes.filter((n) => n.id !== id) : [] });
  });
  es.addEventListener("goto", (e) => evSubs.forEach((f) => f({ type: "goto", section: (JSON.parse((e as MessageEvent).data) as { section: string }).section })));
  es.onerror = () => set({ online: false });
}

/** Valori e casella, dal vivo (lo stream resta aperto finché la Plancia c'è). */
export function usePush(): State {
  useEffect(() => {
    if (users++ === 0) open();
    return () => {
      if (--users === 0) {
        stop?.();
        stop = null;
      }
    };
  }, []);
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => state,
  );
}

/** Le notifiche nuove e i "vai a sezione" mandati dal Mac (per la Plancia). */
export function usePushEvents(fn: (e: Ev) => void) {
  usePush();
  useEffect(() => {
    evSubs.add(fn);
    return () => void evSubs.delete(fn);
  }, [fn]);
}

export async function clearNotes(id?: string) {
  await fetch("/api/notify/clear", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(id ? { id } : {}) });
}
