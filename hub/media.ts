/**
 * Musica e volume del Mac: cosa suona, i tasti play/pausa/avanti/indietro e lo
 * spostamento nel brano, il volume di uscita e del microfono e l'uscita audio.
 *
 * - "In riproduzione" di macOS con `media-control` (Homebrew): da macOS 15.4 MediaRemote è chiuso ai programmi di
 *   terzi e lui lo riapre. `media-control stream` resta aperto solo mentre qualcuno guarda lo stream SSE.
 * - Volume con `osascript` (nessun permesso), uscita audio con `SwitchAudioSource` (switchaudio-osx).
 * - Tutto con argv diretto, niente shell; i numeri per osascript sono interi già controllati.
 *
 *   GET  /api/media                     → Media
 *   GET  /api/media/art?id=…            → copertina (le ultime 5 viste)
 *   POST /api/media/command {action, position?} → {ok, media}
 *   GET  /api/media/stream              → SSE: media, volume, beat
 *   GET  /api/volume                    → Volume
 *   POST /api/volume {output?, muted?, input?, inputMuted?, device?} → Volume
 */

import { existsSync } from "node:fs";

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
  /** secondi, misurati all'istante `at` */
  elapsed: number | null;
  /** epoch ms */
  at: number;
  /** velocità di riproduzione (1 normale): la posizione avanza di `rate` secondi al secondo mentre suona */
  rate: number;
  artId: string | null;
  canSeek: boolean;
  canSkip: boolean;
  error?: string;
};

export type Volume = {
  output: number;
  muted: boolean;
  input: number;
  inputMuted: boolean;
  devices: { name: string; current: boolean }[];
  /** i microfoni (SwitchAudioSource -t input): quello in uso ha current */
  inputs?: { name: string; current: boolean }[];
};

/** Il payload di media-control, già unito con i diff. */
export type Raw = Record<string, unknown>;

export type Run = { code: number; out: string; err: string };
export type Runner = (cmd: string[], timeoutMs?: number) => Promise<Run>;

const ONE_SHOT_MS = 3_000;
const IDLE_KILL_MS = 5_000;
const VOLUME_POLL_MS = 1_500;
const BEAT_MS = 25_000;
const ART_KEEP = 5;
const DEFAULT_INPUT = 70;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const fail = (status: number, msg: string) => new HttpError(status, msg);

// ------------------------------------------------------------------ comandi esterni

async function spawnRun(cmd: string[], timeoutMs = ONE_SHOT_MS): Promise<Run> {
  const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { code, out, err };
}

const found = new Map<string, string>();
/** Prima il PATH, poi Homebrew: sotto launchd il PATH può essere corto. */
function findBin(name: string): string | null {
  const hit = found.get(name);
  if (hit && existsSync(hit)) return hit; // disinstallato nel frattempo: si cerca di nuovo
  const path = Bun.which(name) ?? ["/opt/homebrew/bin", "/usr/local/bin"].map((d) => `${d}/${name}`).find((f) => existsSync(f)) ?? null;
  if (path) found.set(name, path);
  return path;
}

/** settle: attesa dopo un comando prima di rileggere; reuse: per quanto vale una lettura con `get` (ms) */
type Deps = { run: Runner; which: (name: string) => string | null; settle: number; reuse: number };
const realDeps: Deps = { run: spawnRun, which: findBin, settle: 350, reuse: 800 };
let deps: Deps = realDeps;

/** Per i test: comandi finti al posto di quelli veri, e stato azzerato. */
export function setDeps(d?: Partial<Deps>) {
  stopChild();
  deps = { ...realDeps, ...d };
  arts.clear();
  lastArt = null;
  appNames.clear();
  current = null;
  readAt = 0;
  volume = null;
  volumeAt = 0;
  rememberedInput = null;
}

// ------------------------------------------------------------------ media-control: lettura

const isObj = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const round3 = (n: number) => Math.round(n * 1000) / 1000;

const withoutNulls = (o: Raw): Raw => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

/**
 * Una riga di `media-control stream`: {type:"data", diff, payload}. Con diff:false il payload è lo stato intero
 * (vuoto = non suona niente); con diff:true ci sono solo i campi cambiati, e null vuol dire "tolto".
 * Righe che non si capiscono lasciano lo stato com'era.
 */
export function applyStreamLine(prev: Raw | null, line: string): Raw | null {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return prev;
  }
  if (!isObj(msg) || msg.type !== "data") return prev;
  const payload = isObj(msg.payload) ? msg.payload : {};
  if (msg.diff !== true || !prev) return withoutNulls(payload);
  const next = { ...prev };
  for (const [k, v] of Object.entries(payload)) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return next;
}

/** L'uscita di `media-control get`: un oggetto, oppure niente quando non suona niente. */
export function parseGet(out: string): Raw {
  const s = out.trim();
  if (!s || s === "null") return {};
  const v = JSON.parse(s) as unknown;
  if (Array.isArray(v)) return isObj(v[0]) ? v[0] : {}; // con --bundle-id è una lista
  return isObj(v) ? v : {};
}

type Command = { id?: unknown; name?: unknown; enabled?: unknown };
const supports = (raw: Raw, ids: number[], names: string[]) =>
  Array.isArray(raw.supportedCommands) &&
  (raw.supportedCommands as Command[]).some((c) => isObj(c) && c.enabled !== false && (ids.includes(c.id as number) || names.includes(c.name as string)));

export const emptyMedia = (now: number, error?: string): Media => ({
  available: error == null,
  playing: false,
  app: null,
  bundleId: null,
  title: null,
  artist: null,
  album: null,
  duration: null,
  elapsed: null,
  at: now,
  rate: 0,
  artId: null,
  canSeek: false,
  canSkip: false,
  ...(error != null ? { error } : {}),
});

/** Da payload a Media. I tempi arrivano in microsecondi (--micros), oppure in secondi e ISO senza --micros. */
export function toMedia(raw: Raw, extra: { app?: string | null; artId?: string | null; now: number }): Media {
  const bundleId = text(raw.bundleIdentifier);
  const title = text(raw.title);
  if (!bundleId && !title) return emptyMedia(extra.now);
  const micros = (k: string) => (num(raw[k]) != null ? num(raw[k])! / 1e6 : null);
  const duration = micros("durationMicros") ?? num(raw.duration);
  const elapsed = micros("elapsedTimeMicros") ?? num(raw.elapsedTime);
  const ts = num(raw.timestampEpochMicros) != null ? num(raw.timestampEpochMicros)! / 1000 : typeof raw.timestamp === "string" ? Date.parse(raw.timestamp) : NaN;
  const rate = num(raw.playbackRate);
  const playing = typeof raw.playing === "boolean" ? raw.playing : (rate ?? 0) > 0;
  return {
    available: true,
    playing,
    app: extra.app ?? null,
    bundleId,
    title,
    artist: text(raw.artist),
    album: text(raw.album),
    // 0 lo danno le dirette: nessuna durata
    duration: duration != null && duration > 0 ? round3(duration) : null,
    elapsed: elapsed != null ? round3(Math.max(0, elapsed)) : null,
    at: Number.isFinite(ts) ? Math.round(ts) : extra.now,
    rate: rate ?? (playing ? 1 : 0),
    artId: extra.artId ?? null,
    canSeek: supports(raw, [24], ["SeekToPlaybackPosition"]),
    canSkip: supports(raw, [4, 5], ["NextTrack", "PreviousTrack"]),
  };
}

/** La posizione nel brano all'istante `now`: la stessa formula che usa il telefono. */
export function elapsedAt(m: Pick<Media, "elapsed" | "at" | "playing" | "rate" | "duration">, now: number): number | null {
  if (m.elapsed == null) return null;
  const e = m.elapsed + (m.playing ? ((now - m.at) / 1000) * m.rate : 0);
  return Math.max(0, m.duration != null ? Math.min(e, m.duration) : e);
}

/** La Media da mandare: posizione portata ad adesso, così anche chi non la ricalcola vede il punto giusto. */
export function snapshot(m: Media, now = Date.now()): Media {
  const e = elapsedAt(m, now);
  return { ...m, elapsed: e != null ? round3(e) : null, at: now };
}

/** Per capire se è cambiato qualcosa: `at` conta solo mentre la posizione avanza. */
const mediaKey = (m: Media) => JSON.stringify({ ...m, at: m.playing && m.elapsed != null ? m.at : 0 });

// ------------------------------------------------------------------ copertine

type Art = { bytes: Uint8Array; type: string };
const arts = new Map<string, Art>();
let lastArt: { b64: string; id: string } | null = null;

export function sniffImage(b: Uint8Array, fallback?: unknown): string {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  return typeof fallback === "string" && fallback.startsWith("image/") ? fallback : "application/octet-stream";
}

/** L'id della copertina (hash corto dei byte): la stessa immagine ha sempre lo stesso id. */
function artIdOf(raw: Raw): string | null {
  const b64 = text(raw.artworkData);
  if (!b64) return null;
  if (lastArt?.b64 === b64 && arts.has(lastArt.id)) return lastArt.id; // la stessa stringa: niente da decodificare
  const bytes = new Uint8Array(Buffer.from(b64, "base64"));
  if (!bytes.length) return null;
  const id = new Bun.CryptoHasher("sha1").update(bytes).digest("hex").slice(0, 12);
  arts.delete(id); // in fondo alla coda: è la più recente
  arts.set(id, { bytes, type: sniffImage(bytes, raw.artworkMimeType) });
  while (arts.size > ART_KEEP) arts.delete(arts.keys().next().value!);
  lastArt = { b64, id };
  return id;
}

function artResponse(id: string | null): Response {
  const a = id ? arts.get(id) : undefined;
  if (!a) return json({ error: "copertina non trovata" }, 404);
  return new Response(a.bytes, { headers: { "content-type": a.type, "cache-control": "max-age=86400" } });
}

// ------------------------------------------------------------------ nome dell'app

const appNames = new Map<string, { name: string | null; at: number }>();

/** Il nome .app più probabile tra quelli di Spotlight: prima /Applications, poi il percorso più corto. */
export function pickApp(paths: string[]): string | null {
  const apps = paths.map((p) => p.trim()).filter((p) => p.endsWith(".app"));
  const score = (p: string) => (/^(\/System)?\/Applications\/|^\/Users\/[^/]+\/Applications\//.test(p) ? 0 : 1) * 1e4 + (p.split(".app/").length - 1) * 1e3 + p.length;
  const best = apps.sort((a, b) => score(a) - score(b))[0];
  return best ? best.split("/").pop()!.replace(/\.app$/, "") : null;
}

/**
 * "company.thebrowser.dia" → "Dia". Da Spotlight (mdfind) e, se non trova, dal percorso del processo.
 * Mai `application id` di osascript: può aprire l'app.
 */
async function appName(bundleId: string | null, pid: unknown): Promise<string | null> {
  if (!bundleId || !/^[\w.-]{1,200}$/.test(bundleId)) return null;
  const hit = appNames.get(bundleId);
  // i non trovati si riprovano dopo qualche minuto (Spotlight può non aver ancora indicizzato)
  if (hit && (hit.name || Date.now() - hit.at < 300_000)) return hit.name;
  let name: string | null = null;
  const md = await deps.run(["/usr/bin/mdfind", `kMDItemCFBundleIdentifier == '${bundleId}'`]).catch(() => null);
  if (md?.code === 0) name = pickApp(md.out.split("\n"));
  if (!name && Number.isInteger(pid) && (pid as number) > 0) {
    const ps = await deps.run(["/bin/ps", "-o", "comm=", "-p", String(pid)]).catch(() => null);
    name = ps?.code === 0 ? (ps.out.match(/([^/]+)\.app\//)?.[1] ?? null) : null;
  }
  appNames.set(bundleId, { name, at: Date.now() });
  return name;
}

async function build(raw: Raw): Promise<Media> {
  const bundleId = text(raw.bundleIdentifier);
  return toMedia(raw, { app: await appName(bundleId, raw.processIdentifier), artId: artIdOf(raw), now: Date.now() });
}

const missingMediaControl = "media-control non trovato (brew install media-control)";

// ------------------------------------------------------------------ stato condiviso e abbonati allo stream

type Sub = { send: (event: string, data: unknown) => void; mediaKey: string; volumeKey: string };
const subs = new Set<Sub>();

let current: Media | null = null;
let readAt = 0;
let reading: Promise<Media> | null = null;

function deliverMedia(s: Sub) {
  if (!current) return;
  const k = mediaKey(current);
  if (k === s.mediaKey) return;
  s.mediaKey = k;
  s.send("media", snapshot(current));
}

function setMedia(m: Media) {
  current = m;
  for (const s of subs) deliverMedia(s);
}

/** Una lettura con `media-control get`; le richieste che arrivano insieme ne condividono una. */
function readMedia(): Promise<Media> {
  reading ??= (async () => {
    const bin = deps.which("media-control");
    if (!bin) return emptyMedia(Date.now(), missingMediaControl);
    const r = await deps.run([bin, "get", "--micros"]).catch((e): Run => ({ code: -1, out: "", err: (e as Error).message }));
    if (r.code !== 0) return emptyMedia(Date.now(), `media-control: ${(r.err || r.out).trim().slice(0, 200) || `uscito con ${r.code}`}`);
    try {
      return await build(parseGet(r.out));
    } catch {
      return emptyMedia(Date.now(), "media-control: risposta non valida");
    }
  })()
    .then((m) => {
      readAt = Date.now();
      setMedia(m);
      return m;
    })
    .finally(() => (reading = null));
  return reading;
}

/** Lo stato attuale: quello dello stream se è acceso, se no una lettura (riusata per un attimo). */
async function getMedia(): Promise<Media> {
  if (current && (streamRaw != null || Date.now() - readAt < deps.reuse)) return current;
  return readMedia();
}

// ------------------------------------------------------------------ media-control stream (uno solo, condiviso)

let child: Bun.Subprocess | null = null;
let streamRaw: Raw | null = null;
// se l'hub si ferma, media-control non resta in giro
process.once("exit", () => child?.kill());
let killTimer: ReturnType<typeof setTimeout> | undefined;
let restartTimer: ReturnType<typeof setTimeout> | undefined;
let backoff = 1_000;
let lineQueue: Promise<void> = Promise.resolve();

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void) {
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of stream) {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  }
}

function startChild() {
  clearTimeout(killTimer);
  killTimer = undefined;
  if (child || restartTimer) return;
  const bin = deps.which("media-control");
  if (!bin) {
    setMedia(emptyMedia(Date.now(), missingMediaControl));
    return;
  }
  const started = Date.now();
  let p: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    p = Bun.spawn([bin, "stream", "--micros"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  } catch (e) {
    setMedia(emptyMedia(Date.now(), `media-control: ${(e as Error).message}`));
    return;
  }
  child = p;
  streamRaw = null;
  readLines(p.stdout, (line) => {
    // in ordine: il nome dell'app si cerca in modo asincrono, ma le righe non si devono scavalcare
    lineQueue = lineQueue.then(async () => {
      if (child !== p) return;
      const next = applyStreamLine(streamRaw, line);
      if (next === streamRaw || !next) return;
      streamRaw = next;
      const m = await build(next);
      if (child === p) setMedia(m);
    }).catch((e) => console.error("media-control stream:", (e as Error).message));
  }).catch(() => {});
  p.exited.then(() => {
    if (child !== p) return; // fermato da noi
    child = null;
    streamRaw = null;
    if (!subs.size) return;
    // se è morto da solo si riaccende, aspettando sempre di più se continua a morire
    if (Date.now() - started > 30_000) backoff = 1_000;
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      if (subs.size) startChild();
    }, backoff);
    backoff = Math.min(backoff * 2, 30_000);
  });
}

function stopChild() {
  clearTimeout(killTimer);
  clearTimeout(restartTimer);
  killTimer = restartTimer = undefined;
  const p = child;
  child = null;
  streamRaw = null;
  p?.kill();
}

// ------------------------------------------------------------------ comandi

const ACTIONS: Record<string, string[]> = {
  toggle: ["toggle-play-pause"],
  play: ["play"],
  pause: ["pause"],
  next: ["next-track"],
  previous: ["previous-track"],
  shuffle: ["toggle-shuffle"],
  repeat: ["toggle-repeat"],
  back15: ["go-back-fifteen-seconds"],
  skip15: ["skip-fifteen-seconds"],
};

/** Gli argomenti di media-control per un'azione del telefono; la posizione resta dentro il brano. */
export function commandArgs(b: Record<string, unknown>, duration: number | null = null): string[] {
  const action = b.action;
  if (action === "seek") {
    const pos = b.position;
    if (typeof pos !== "number" || !Number.isFinite(pos)) throw fail(400, "posizione non valida");
    const max = duration ?? 7 * 86_400;
    return ["seek", String(round3(Math.min(Math.max(0, pos), max)))];
  }
  if (typeof action !== "string" || !Object.hasOwn(ACTIONS, action)) throw fail(400, "azione non valida");
  return ACTIONS[action];
}

async function command(b: Record<string, unknown>) {
  let args = commandArgs(b); // prima si controlla, poi si legge la durata per tenere la posizione dentro il brano
  const bin = deps.which("media-control");
  if (!bin) throw fail(503, missingMediaControl);
  if (args[0] === "seek") args = commandArgs(b, (await getMedia()).duration);
  const r = await deps.run([bin, ...args]);
  if (r.code !== 0) throw fail(502, `media-control ${args[0]}: ${(r.err || r.out).trim().slice(0, 200) || `uscito con ${r.code}`}`);
  // l'app ci mette un attimo a cambiare stato: si aspetta e si rilegge
  if (deps.settle) await Bun.sleep(deps.settle);
  return { ok: true, media: snapshot(await readMedia()) };
}

// ------------------------------------------------------------------ volume

let volume: Volume | null = null;
let volumeAt = 0;
let rememberedInput: number | null = null;
let volumeTimer: ReturnType<typeof setInterval> | undefined;
let polling = false;

/** "output volume:69, input volume:27, alert volume:100, output muted:false"; "missing value" se il dispositivo non lo ha. */
export function parseVolumeSettings(s: string): { output: number | null; input: number | null; muted: boolean } {
  const field = (k: string) => s.match(new RegExp(`${k}:\\s*([^,]+)`))?.[1]?.trim() ?? "";
  const int = (v: string) => (/^\d+$/.test(v) ? Math.min(100, Number(v)) : null);
  return { output: int(field("output volume")), input: int(field("input volume")), muted: field("output muted") === "true" };
}

export function toVolume(settings: string, all: string, cur: string, allIn = "", curIn = ""): Volume {
  const v = parseVolumeSettings(settings);
  const list = (out: string, now: string) => [...new Set(out.split("\n").map((l) => l.trim()).filter(Boolean))].map((name) => ({ name, current: name === now.trim() }));
  // uscite senza volume regolabile (HDMI, alcune digitali) danno "missing value": qui diventa 0
  const input = v.input ?? 0;
  const out: Volume = { output: v.output ?? 0, muted: v.muted, input, inputMuted: input === 0, devices: list(all, cur) };
  if (allIn.trim()) out.inputs = list(allIn, curIn);
  return out;
}

async function readVolume(): Promise<Volume> {
  const sas = deps.which("SwitchAudioSource");
  const [settings, all, cur, allIn, curIn] = await Promise.all([
    deps.run(["/usr/bin/osascript", "-e", "get volume settings"]),
    sas ? deps.run([sas, "-a", "-t", "output"]) : null,
    sas ? deps.run([sas, "-c", "-t", "output"]) : null,
    sas ? deps.run([sas, "-a", "-t", "input"]) : null,
    sas ? deps.run([sas, "-c", "-t", "input"]) : null,
  ]);
  if (settings.code !== 0) throw fail(502, `osascript: ${settings.err.trim().slice(0, 200) || `uscito con ${settings.code}`}`);
  const ok = (r: Run | null) => (r?.code === 0 ? r.out : "");
  const v = toVolume(settings.out, ok(all), ok(cur), ok(allIn), ok(curIn));
  volumeAt = Date.now();
  setVolume(v);
  return v;
}

function deliverVolume(s: Sub) {
  if (!volume) return;
  const k = JSON.stringify(volume);
  if (k === s.volumeKey) return;
  s.volumeKey = k;
  s.send("volume", volume);
}

function setVolume(v: Volume) {
  volume = v;
  for (const s of subs) deliverVolume(s);
}

/** Un livello 0-100 intero; altro che un numero è un errore. */
function level(v: unknown, what: string): number | null {
  if (v === undefined) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) throw fail(400, `${what} non valido`);
  return Math.round(Math.min(100, Math.max(0, v)));
}
function bool(v: unknown, what: string): boolean | null {
  if (v === undefined) return null;
  if (typeof v !== "boolean") throw fail(400, `${what} non valido`);
  return v;
}

export type VolumePlan = { device: string | null; inputDevice?: string; script: string[]; remember: number | null };

/**
 * Cosa fare per una richiesta del telefono, partendo dal volume di adesso. Il "microfono muto" è il volume di
 * ingresso a 0: prima si ricorda quello che c'era, per rimetterlo quando si toglie il muto (70 se non si sa).
 */
export function volumePlan(b: Record<string, unknown>, cur: Volume, remembered: number | null): VolumePlan {
  const output = level(b.output, "volume");
  const muted = bool(b.muted, "muto");
  let input = level(b.input, "volume del microfono");
  const inputMuted = bool(b.inputMuted, "microfono muto");
  let device: string | null = null;
  if (b.device !== undefined) {
    if (typeof b.device !== "string" || !cur.devices.some((d) => d.name === b.device)) throw fail(400, "uscita audio sconosciuta");
    device = b.device;
  }
  let inputDevice: string | undefined;
  if (b.inputDevice !== undefined) {
    if (typeof b.inputDevice !== "string" || !cur.inputs?.some((d) => d.name === b.inputDevice)) throw fail(400, "microfono sconosciuto");
    inputDevice = b.inputDevice;
  }
  let remember = remembered;
  if (inputMuted === true) {
    if (cur.input > 0) remember = cur.input;
    input = 0;
  } else if (inputMuted === false && input == null && cur.input === 0) input = remembered ?? DEFAULT_INPUT;
  const script: string[] = [];
  if (output != null) script.push(`set volume output volume ${output}`);
  if (muted != null) script.push(`set volume output muted ${muted}`);
  if (input != null) script.push(`set volume input volume ${input}`);
  return { device, inputDevice, script, remember };
}

async function changeVolume(b: Record<string, unknown>): Promise<Volume> {
  const plan = volumePlan(b, await readVolume(), rememberedInput);
  // prima l'uscita: il volume poi vale per quella nuova
  if (plan.device) {
    const r = await deps.run([deps.which("SwitchAudioSource")!, "-s", plan.device, "-t", "output"]);
    if (r.code !== 0) throw fail(502, `SwitchAudioSource: ${(r.err || r.out).trim().slice(0, 200)}`);
  }
  if (plan.inputDevice) {
    const r = await deps.run([deps.which("SwitchAudioSource")!, "-s", plan.inputDevice, "-t", "input"]);
    if (r.code !== 0) throw fail(502, `SwitchAudioSource: ${(r.err || r.out).trim().slice(0, 200)}`);
  }
  if (plan.script.length) {
    const r = await deps.run(["/usr/bin/osascript", ...plan.script.flatMap((l) => ["-e", l])]);
    if (r.code !== 0) throw fail(502, `osascript: ${r.err.trim().slice(0, 200)}`);
  }
  rememberedInput = plan.remember;
  return readVolume();
}

/** Il volume cambia anche dalla tastiera del Mac: lo si rilegge solo mentre qualcuno guarda. */
function startVolumePoll() {
  volumeTimer ??= setInterval(() => {
    if (polling) return;
    polling = true;
    readVolume()
      .catch(() => {})
      .finally(() => (polling = false));
  }, VOLUME_POLL_MS);
}
function stopVolumePoll() {
  clearInterval(volumeTimer);
  volumeTimer = undefined;
}

// ------------------------------------------------------------------ stream SSE

function subscribe(s: Sub) {
  subs.add(s);
  startChild();
  startVolumePoll();
  return () => {
    if (!subs.delete(s) || subs.size) return;
    stopVolumePoll();
    // media-control si spegne poco dopo: chi riapre subito la pagina lo ritrova acceso
    clearTimeout(killTimer);
    killTimer = setTimeout(() => {
      if (!subs.size) stopChild();
    }, IDLE_KILL_MS);
  };
}

function mediaStream(req: Request): Response {
  const enc = new TextEncoder();
  let off: (() => void) | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  const stop = () => {
    if (closed) return;
    closed = true;
    off?.();
    clearInterval(beat);
  };
  const body = new ReadableStream({
    start(ctrl) {
      const sub: Sub = {
        send: (event, data) => {
          if (closed) return;
          try {
            ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          } catch {
            stop(); // il telefono se n'è andato
          }
        },
        mediaKey: "",
        volumeKey: "",
      };
      off = subscribe(sub);
      // subito lo stato attuale; se intanto è arrivato dallo stream, non si manda due volte
      getMedia().then(
        () => deliverMedia(sub),
        () => {},
      );
      (volume && Date.now() - volumeAt < VOLUME_POLL_MS ? Promise.resolve() : readVolume()).then(
        () => deliverVolume(sub),
        (e) => sub.send("hub-error", { error: (e as Error).message }),
      );
      beat = setInterval(() => sub.send("beat", {}), BEAT_MS);
      req.signal.addEventListener("abort", stop);
    },
    cancel: stop,
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
}

// ------------------------------------------------------------------ rotte

const json = (data: unknown, status = 200) => Response.json(data, { status });

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = (await req.json()) as unknown;
    return isObj(b) ? b : {};
  } catch {
    return {};
  }
}

const only = (req: Request, method: string) => {
  if (req.method !== method) throw fail(405, "metodo non permesso");
};

/** Le rotte di musica e volume; null per i percorsi che non sono suoi. */
export async function mediaApi(req: Request, url: URL): Promise<Response | null> {
  const p = url.pathname;
  try {
    if (p === "/api/media") {
      only(req, "GET");
      return json(snapshot(await getMedia()));
    }
    if (p === "/api/media/art") {
      only(req, "GET");
      return artResponse(url.searchParams.get("id"));
    }
    if (p === "/api/media/command") {
      only(req, "POST");
      return json(await command(await body(req)));
    }
    if (p === "/api/media/stream") {
      only(req, "GET");
      return mediaStream(req);
    }
    if (p === "/api/volume") {
      if (req.method === "POST") return json(await changeVolume(await body(req)));
      only(req, "GET");
      return json(await readVolume());
    }
    return null;
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 502;
    return json({ error: e instanceof Error ? e.message : String(e) }, status);
  }
}
