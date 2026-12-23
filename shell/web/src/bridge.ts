// Ponte verso Android (window.CellNative, vedi shell/android/.../Bridge.java).
// Nel browser del Mac non esiste: si usano dati finti, così l'interfaccia si sviluppa anche lì.

import { holdUpdates } from "./selfUpdate";
import { cancelWebRecording, startWebRecording, stopWebRecording, webRecordingAvailable, webRecordingLevel } from "./webRecorder";

export type App = { pkg: string; activity: string; label: string };
export type Battery = { level: number; charging: boolean; plugged: boolean };
export type Insets = { top: number; bottom: number; left: number; right: number };

type Native = {
  startRecording(): string;
  stopRecording(): string;
  cancelRecording(): void;
  recordingLevel(): number;
  apps(): string;
  icon(pkg: string): string;
  launch(pkg: string): boolean;
  openSettings(): void;
  openPreview?(url: string, title: string): boolean;
  paired?(): boolean;
  setup?(): void;
  recents?(requestJson: string, id: string): void;
  battery(): string;
  insets(): string;
  device(): string;
  clipInfo?(): string;
  clipText?(): string;
};

const native = (window as unknown as { CellNative?: Native }).CellNative;
export const onPhone = native !== undefined;
/** Si può dettare: sul telefono sempre, nel browser solo in https (Safari dà il microfono solo lì). */
export const canRecord = onPhone || webRecordingAvailable();

const MOCK_APPS: App[] = ["Impostazioni", "Fotocamera", "Galleria", "Telefono", "Messaggi", "Browser", "File", "Orologio", "Calcolatrice", "Contatti", "Musica", "Termux"].map(
  (label) => ({ pkg: `mock.${label.toLowerCase()}`, activity: "", label }),
);

const parse = <T>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

/** Un blocco solo per la registrazione, acceso e spento sui cambi (start due volte o stop due volte non contano). */
let recording = false;
function recordingHold(on: boolean) {
  if (on === recording) return;
  recording = on;
  holdUpdates(on, "registrazione");
}

export const cell = {
  /**
   * Dettatura: WAV 16 kHz mono in base64. Sul telefono la registra Android (Recorder.java), altrove il browser
   * (webRecorder.ts, serve https). "ok", "permission" o il messaggio d'errore. Va chiamata dentro un tocco.
   */
  startRecording: async (): Promise<string> => {
    const r = native ? native.startRecording() : await startWebRecording();
    recordingHold(r === "ok"); // niente aggiornamento automatico mentre si registra
    return r;
  },
  stopRecording: (): string => (recordingHold(false), native ? native.stopRecording() : stopWebRecording()),
  cancelRecording: () => (recordingHold(false), native ? native.cancelRecording() : cancelWebRecording()),
  recordingLevel: (): number => (native ? native.recordingLevel() : webRecordingLevel()),
  apps: (): App[] =>
    (native ? parse<App[]>(native.apps(), []) : MOCK_APPS).sort((a, b) => a.label.localeCompare(b.label, "it")),
  icon: (pkg: string): string => (native ? native.icon(pkg) : ""),
  launch: (pkg: string) => (native ? native.launch(pkg) : console.log("launch", pkg)),
  openSettings: () => native?.openSettings(),
  /** false solo nell'app Android non ancora collegata a un Mac: `setup` apre la pagina per farlo. */
  paired: (): boolean => native?.paired?.() ?? true,
  setup: () => native?.setup?.(),
  /** Apre un sito in una WebView a parte senza ponte. false se l'APK è vecchio o l'indirizzo non è dell'hub. */
  openPreview: (url: string, title: string): boolean => (native?.openPreview ? native.openPreview(url, title) : false),
  battery: (): Battery => (native ? parse(native.battery(), { level: 0, charging: false, plugged: false }) : { level: 76, charging: false, plugged: false }),
  /** Appunti del telefono, senza il testo: quando, se arrivano dal Mac, se sensibili (APK nuovo; {} se manca). */
  clipInfo: (): { ts?: number; fromMac?: boolean; sensitive?: boolean; text?: boolean } => (native?.clipInfo ? parse(native.clipInfo(), {}) : {}),
  /** Il testo degli appunti del telefono (solo quando l'utente chiede di inviarlo). */
  clipText: (): string => (native?.clipText ? native.clipText() : ""),
  insets: (): Insets => (native ? parse(native.insets(), { top: 0, bottom: 0, left: 0, right: 0 }) : { top: 28, bottom: 16, left: 0, right: 0 }),
};

/** Eventi da Android: battery, apps, home, back, resume, clipFocus. */
export function onCell<T = unknown>(name: string, fn: (detail: T) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<T>).detail);
  window.addEventListener(`cell:${name}`, h);
  return () => window.removeEventListener(`cell:${name}`, h);
}

// ------------------------------------------------------------------ app aperte (aiutante root, vedi Recents.java)

export type RecentTask = { taskId: number; pkg: string; activity: string; label: string; lastActive: number; running: boolean };
type RecentsReply = { id: string; ok: boolean; data?: unknown; error?: string };
let recentsSeq = 0;

/** Una richiesta all'aiutante root del telefono; la risposta arriva con l'evento cell:recentsResult. */
export function recentsCall<T>(req: { cmd: "status" | "ping" | "config" | "list" | "snapshot" | "open" | "close"; taskId?: number; replaceOverview?: boolean }): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!native?.recents) return reject(new Error(native ? "Aggiorna l'app del telefono" : "Disponibile solo sul telefono"));
    const id = `r${++recentsSeq}`;
    const timer = setTimeout(() => (off(), reject(new Error("Il telefono non risponde"))), 40_000);
    const off = onCell<RecentsReply>("recentsResult", (d) => {
      if (d.id !== id) return;
      off();
      clearTimeout(timer);
      if (d.ok) resolve(d.data as T);
      else reject(new Error(d.error ?? "errore"));
    });
    native.recents(JSON.stringify(req), id);
  });
}
