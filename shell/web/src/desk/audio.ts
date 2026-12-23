// Musica e volume del Mac (hub/media.ts): uno stream solo per tutta la Plancia, aperto finché qualcuno guarda.
import { useEffect, useState, useSyncExternalStore } from "react";
import { liveStream } from "../liveStream";

export type Media = {
  available: boolean;
  playing: boolean;
  app: string | null;
  bundleId: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  /** secondi */
  duration: number | null;
  /** secondi, misurati all'istante `at` (ms): si va avanti da soli finché suona */
  elapsed: number | null;
  at: number;
  rate?: number;
  artId: string | null;
  canSeek: boolean;
  canSkip: boolean;
  error?: string;
};
export type Volume = { output: number; muted: boolean; input: number; inputMuted: boolean; devices: { name: string; current: boolean }[]; inputs?: { name: string; current: boolean }[] };
type State = { media: Media | null; volume: Volume | null; online: boolean };

let state: State = { media: null, volume: null, online: false };
const subs = new Set<() => void>();
let stop: (() => void) | null = null;
let users = 0;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  for (const fn of subs) fn();
};

function open() {
  clearTimeout(closeTimer);
  if (stop) return;
  stop = liveStream("/api/media/stream", (es) => {
    // l'hub manda la posizione "adesso": si conta dall'ora del telefono, così un orologio sfasato non sposta la barra
    es.addEventListener("media", (e) => set({ media: { ...JSON.parse((e as MessageEvent).data), at: Date.now() }, online: true }));
    es.addEventListener("volume", (e) => set({ volume: JSON.parse((e as MessageEvent).data), online: true }));
    es.onerror = () => set({ online: false }); // riprova da solo (e liveStream riapre quelle appese)
  });
}
function close() {
  // un attimo di grazia: passando da Home a Musica lo stream non si chiude e riapre
  closeTimer = setTimeout(() => {
    stop?.();
    stop = null;
  }, 3000);
}

/** Lo stato della musica e del volume del Mac, dal vivo. */
export function useAudio(): State {
  useEffect(() => {
    if (users++ === 0) open();
    return () => {
      if (--users === 0) close();
    };
  }, []);
  return useSyncExternalStore(
    (fn) => (subs.add(fn), () => subs.delete(fn)),
    () => state,
  );
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(d.error ?? `l'hub ha risposto ${r.status}`);
  return d;
}

export const audio = {
  command: async (action: "toggle" | "play" | "pause" | "next" | "previous" | "seek" | "shuffle" | "repeat" | "back15" | "skip15", position?: number) => {
    // il tasto risponde subito; lo stream conferma un attimo dopo
    if (action === "toggle" && state.media) set({ media: { ...state.media, playing: !state.media.playing, at: Date.now(), elapsed: elapsedNow(state.media) } });
    const r = await post<{ ok: boolean; media: Media }>("/api/media/command", { action, position });
    if (r.media) set({ media: { ...r.media, at: Date.now() } });
  },
  volume: async (patch: Partial<Pick<Volume, "output" | "muted" | "input" | "inputMuted">> & { device?: string; inputDevice?: string }) => {
    if (state.volume) set({ volume: { ...state.volume, ...patch } });
    set({ volume: await post<Volume>("/api/volume", patch) });
  },
};

/** Dove è arrivato il brano adesso (secondi). */
export function elapsedNow(m: Media, now = Date.now()): number | null {
  if (m.elapsed == null) return null;
  const t = m.elapsed + (m.playing ? ((now - m.at) / 1000) * (m.rate ?? 1) : 0);
  return m.duration ? Math.min(m.duration, Math.max(0, t)) : Math.max(0, t);
}

/** Ridisegna ogni secondo mentre suona (per la barra del brano). */
export function useTicker(on: boolean) {
  const [, setT] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setT((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

export const clock = (s: number | null) => (s == null ? "–:––" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`);
export const artUrl = (id: string) => `/api/media/art?id=${encodeURIComponent(id)}`;
