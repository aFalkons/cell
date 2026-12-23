/**
 * Tasti della Plancia, stile Stream Deck.
 *
 * La configurazione sta sul Mac (~/.config/cell-agent/deck.json); il telefono la legge, la modifica e, per premere un
 * tasto, manda solo pagina e id: cosa fare lo decide l'hub leggendo il file. Niente permesso Accessibilità (scelta
 * dell'utente, 26/11): niente combinazioni di tasti né testo incollato; quelle cose si fanno con un Comando Rapido.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG } from "./paths.ts";
import { BadRequest, CliError, cli } from "./gx.ts";
import { refreshInventory } from "./inventory.ts";
import { sendMessage } from "./chat.ts";
import { mediaApi } from "./media.ts";
import { brightness, dock, lockScreen } from "./macctl.ts";

const FILE = join(CONFIG, "deck.json");
const ICONS = join(homedir(), ".cache/cell-agent/app-icons");
/** 6 colonne × 3 righe per pagina: quello che entra nel telefono girato con tasti grandi da premere senza guardare */
export const COLS = 6;
export const ROWS = 3;
export const SLOTS = COLS * ROWS;
const MAX_PAGES = 12;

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
/** Dove sta un elemento sulla griglia della pagina: colonna, riga (da 0), larghezza e altezza in celle. */
export type Cell = { x: number; y: number; w: number; h: number };
/** Un tasto: una cella, un'azione sul Mac. */
export type Key = { id: string; kind?: "key"; label: string; icon: KeyIcon; color?: string; pattern?: string; action: Action; hold?: boolean };
/** Motivi di sfondo di tasti e widget (desk-more.css). */
const PATTERNS = ["dots", "grid", "stripes", "waves", "glow"];
/** Un widget: più celle, mostra qualcosa (musica, meteo, quote…). Le opzioni dipendono dal tipo. */
export type Widget = { id: string; kind: "widget"; widget: string; options?: Record<string, string | number | boolean>; color?: string };
export type Item = (Key | Widget) & Cell;
export type Page = { id: string; name: string; items: Item[] };
export type Deck = { version: 2; pages: Page[] };
export type RunResult = { ok: boolean; message: string; output?: string; running?: boolean };

// ------------------------------------------------------------------ validazione (il file lo scrive il telefono)

const str = (v: unknown, what: string, max: number, min = 1): string => {
  if (typeof v !== "string") throw new BadRequest(`${what} mancante`);
  const s = v.trim();
  if (s.length < min) throw new BadRequest(`${what} vuoto`);
  if (s.length > max) throw new BadRequest(`${what} troppo lungo`);
  return s;
};
const oneOf = <T extends string>(v: unknown, what: string, ok: readonly T[]): T => {
  if (!ok.includes(v as T)) throw new BadRequest(`${what} non valido`);
  return v as T;
};
const ID = /^[\w-]{1,64}$/;
const BUNDLE = /^[\w.-]{1,200}$/;
const id = (v: unknown, what: string) => {
  if (typeof v !== "string" || !ID.test(v)) throw new BadRequest(`${what} non valido`);
  return v;
};
const bundle = (v: unknown) => {
  if (typeof v !== "string" || !BUNDLE.test(v)) throw new BadRequest("app non valida");
  return v;
};
const COLOR = /^#[0-9a-f]{6}$/i;

function icon(v: unknown): KeyIcon {
  const o = (v ?? {}) as Record<string, unknown>;
  if (o.kind === "app") return { kind: "app", bundleId: bundle(o.bundleId) };
  if (o.kind === "emoji") return { kind: "emoji", text: str(o.text, "emoji", 16) };
  return { kind: "symbol", name: typeof o.name === "string" && /^[a-zA-Z]{1,24}$/.test(o.name) ? o.name : "zap" };
}

export function action(v: unknown): Action {
  const o = (v ?? {}) as Record<string, unknown>;
  switch (o.type) {
    case "app":
      return { type: "app", bundleId: bundle(o.bundleId), name: str(o.name, "nome dell'app", 120) };
    case "url": {
      const url = str(o.url, "indirizzo", 2000);
      // qualunque schema (https:, obsidian:, raycast:…): li apre macOS con l'app giusta
      if (!/^[a-z][a-z0-9+.-]*:\S+$/i.test(url)) throw new BadRequest("indirizzo non valido");
      return { type: "url", url };
    }
    case "shortcut":
      return { type: "shortcut", name: str(o.name, "Comando Rapido", 200) };
    case "command": {
      const cwd = typeof o.cwd === "string" && o.cwd.trim() ? str(o.cwd, "cartella", 1000) : undefined;
      if (cwd && !cwd.startsWith("/") && !cwd.startsWith("~")) throw new BadRequest("la cartella va scritta per intero (/… o ~/…)");
      return { type: "command", command: str(o.command, "comando", 4000), ...(cwd ? { cwd } : {}) };
    }
    case "media":
      return { type: "media", what: oneOf(o.what, "comando musica", ["toggle", "next", "previous", "shuffle", "repeat", "back15", "skip15"] as const) };
    case "volume":
      return { type: "volume", what: oneOf(o.what, "comando volume", ["up", "down", "mute", "panic"] as const) };
    case "mic":
      return { type: "mic" };
    case "system":
      return { type: "system", what: oneOf(o.what, "comando di sistema", ["displaySleep", "sleep", "lock", "mission", "expose", "desktop", "launchpad"] as const) };
    case "brightness":
      return { type: "brightness", what: oneOf(o.what, "comando luminosità", ["up", "down"] as const) };
    case "agent-new":
      return { type: "agent-new", projectId: id(o.projectId, "progetto"), agentId: id(o.agentId, "agente") };
    case "agent-prompt":
      return { type: "agent-prompt", sessionId: id(o.sessionId, "sessione"), text: str(o.text, "messaggio", 20_000), mode: o.mode === "queue" ? "queue" : "send" };
    case "page":
      return { type: "page", pageId: id(o.pageId, "pagina") };
  }
  throw new BadRequest("azione non valida");
}

function cell(o: Record<string, unknown>, widget: boolean): Cell {
  const n = (v: unknown, what: string, min: number, max: number) => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new BadRequest(`${what} fuori dalla griglia`);
    return v;
  };
  const x = n(o.x, "colonna", 0, COLS - 1);
  const y = n(o.y, "riga", 0, ROWS - 1);
  // un widget può prendere quante celle vuole, un tasto ("tasto grande") fino a 3 × 3; sempre dentro la pagina
  const w = n(o.w ?? 1, "larghezza", 1, widget ? COLS - x : Math.min(3, COLS - x));
  const h = n(o.h ?? 1, "altezza", 1, widget ? ROWS - y : Math.min(3, ROWS - y));
  return { x, y, w, h };
}

const OPT_KEY = /^[a-zA-Z][\w-]{0,31}$/;
function options(v: unknown): Record<string, string | number | boolean> | undefined {
  if (v == null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new BadRequest("opzioni del widget non valide");
  const out: Record<string, string | number | boolean> = {};
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > 24) throw new BadRequest("troppe opzioni nel widget");
  for (const [k, val] of entries) {
    if (!OPT_KEY.test(k)) throw new BadRequest("opzione del widget non valida");
    if (typeof val === "string") out[k] = val.slice(0, 2000);
    else if (typeof val === "boolean" || (typeof val === "number" && Number.isFinite(val))) out[k] = val;
  }
  return Object.keys(out).length ? out : undefined;
}

function item(v: unknown): Item {
  const o = (v ?? {}) as Record<string, unknown>;
  if (o.kind === "widget") {
    if (typeof o.widget !== "string" || !/^[a-z][\w-]{0,31}$/.test(o.widget)) throw new BadRequest("tipo di widget non valido");
    const w: Widget & Cell = { id: id(o.id, "widget"), kind: "widget", widget: o.widget, ...cell(o, true) };
    const opts = options(o.options);
    if (opts) w.options = opts;
    if (typeof o.color === "string" && COLOR.test(o.color)) w.color = o.color.toLowerCase();
    return w;
  }
  const k: Key & Cell = { id: id(o.id, "tasto"), label: str(o.label, "nome del tasto", 40, 0), icon: icon(o.icon), action: action(o.action), ...cell(o, false) };
  if (typeof o.color === "string" && COLOR.test(o.color)) k.color = o.color.toLowerCase();
  if (typeof o.pattern === "string" && PATTERNS.includes(o.pattern)) k.pattern = o.pattern;
  if (o.hold === true) k.hold = true;
  return k;
}

/** Le pagine di prima (versione 1: 18 posti in fila, null = vuoto) diventano elementi con la loro cella. */
function fromSlots(keys: unknown[]): unknown[] {
  return keys.flatMap((k, i) => (k && typeof k === "object" ? [{ ...(k as object), x: i % COLS, y: Math.floor(i / COLS), w: 1, h: 1 }] : []));
}

export function validDeck(v: unknown): Deck {
  const o = (v ?? {}) as Record<string, unknown>;
  if (!Array.isArray(o.pages) || !o.pages.length) throw new BadRequest("serve almeno una pagina");
  if (o.pages.length > MAX_PAGES) throw new BadRequest(`al massimo ${MAX_PAGES} pagine`);
  const seen = new Set<string>();
  const pages = o.pages.map((p: Record<string, unknown>) => {
    const pid = id(p?.id, "pagina");
    if (seen.has(pid)) throw new BadRequest("due pagine con lo stesso id");
    seen.add(pid);
    const raw = Array.isArray(p.items) ? p.items : Array.isArray(p.keys) ? fromSlots(p.keys.slice(0, SLOTS)) : [];
    if (raw.length > SLOTS) throw new BadRequest("troppi elementi nella pagina");
    const items = raw.map(item);
    if (new Set(items.map((x) => x.id)).size !== items.length) throw new BadRequest("due elementi con lo stesso id nella stessa pagina");
    // nessuna cella occupata due volte
    const taken = new Set<number>();
    for (const it of items)
      for (let dy = 0; dy < it.h; dy++)
        for (let dx = 0; dx < it.w; dx++) {
          const c = (it.y + dy) * COLS + it.x + dx;
          if (taken.has(c)) throw new BadRequest("due elementi sulla stessa cella");
          taken.add(c);
        }
    items.sort((a, b) => a.y - b.y || a.x - b.x);
    return { id: pid, name: str(p.name, "nome della pagina", 24), items };
  });
  return { version: 2, pages };
}

// ------------------------------------------------------------------ file

const app = (bundleId: string, name: string, label = name): Key => ({ id: `app-${bundleId.replace(/[^\w-]/g, "-")}`.slice(0, 64), label, icon: { kind: "app", bundleId }, action: { type: "app", bundleId, name } });
const sym = (kid: string, label: string, name: string, a: Action, extra: Partial<Key> = {}): Key => ({ id: kid, label, icon: { kind: "symbol", name }, action: a, ...extra });

/** Il primo giro: le app che ci sono su questo Mac, la musica e lo schermo. Tutto si cambia dal telefono. */
export function defaultDeck(installed: { bundleId: string; name: string }[]): Deck {
  const want: [string, string][] = [
    ["com.madda.ghostex.host", "Ghostex"],
    ["com.todesktop.230313mzl4w4u92", "Cursor"],
    ["dev.zed.Zed", "Zed"],
    ["com.mitchellh.ghostty", "Ghostty"],
    ["company.thebrowser.dia", "Dia"],
    ["md.obsidian", "Obsidian"],
    ["net.whatsapp.WhatsApp", "WhatsApp"],
    ["com.readdle.SparkDesktop", "Spark"],
    ["com.clickup.desktop-app", "ClickUp"],
    ["com.hnc.Discord", "Discord"],
    ["com.github.th-ch.youtube-music", "YouTube Music"],
  ];
  const have = new Map(installed.map((a) => [a.bundleId, a.name]));
  const apps = want.filter(([b]) => have.has(b)).map(([b, label]) => app(b, have.get(b)!, label));
  const keys: (Key | null)[] = Array(SLOTS).fill(null);
  // prima riga: le app (la stessa riga compare nella Home); seconda: musica e volume; terza: altre app e lo schermo
  apps.slice(0, 6).forEach((k, i) => (keys[i] = k));
  const controls = [
    sym("play", "Play / pausa", "play", { type: "media", what: "toggle" }),
    sym("prev", "Indietro", "prev", { type: "media", what: "previous" }),
    sym("next", "Avanti", "next", { type: "media", what: "next" }),
    sym("vol-down", "Volume −", "volume", { type: "volume", what: "down" }),
    sym("vol-up", "Volume +", "volume", { type: "volume", what: "up" }),
    sym("mic", "Microfono", "mic", { type: "mic" }),
  ];
  controls.forEach((k, i) => (keys[6 + i] = k));
  apps.slice(6, 11).forEach((k, i) => (keys[12 + i] = k));
  keys[17] = sym("screen-off", "Spegni schermo", "monitor", { type: "system", what: "displaySleep" }, { hold: true });
  return validDeck({ pages: [{ id: "mac", name: "Mac", keys }] });
}

let cached: Deck | null = null;

export async function readDeck(): Promise<Deck> {
  if (cached) return cached;
  if (existsSync(FILE)) {
    try {
      return (cached = validDeck(JSON.parse(readFileSync(FILE, "utf8"))));
    } catch (e) {
      // file rovinato: lo si tiene da parte e si riparte, invece di lasciare il telefono senza tasti
      renameSync(FILE, `${FILE}.rotto-${Date.now()}`);
      console.error("deck.json non valido, messo da parte:", (e as Error).message);
    }
  }
  return saveDeck(defaultDeck(await listApps()));
}

export function saveDeck(d: Deck): Deck {
  const deck = validDeck(d);
  mkdirSync(CONFIG, { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(deck, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
  return (cached = deck);
}

// ------------------------------------------------------------------ app del Mac e icone

type AppInfo = { name: string; bundleId: string; path: string };
let apps: { at: number; list: AppInfo[] } | null = null;
const APP_DIRS = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", join(homedir(), "Applications")];

async function sh(cmd: string[], timeoutMs = 10_000): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { code, out, err };
}

/** Le app installate, con il nome che mostra il Finder. Una chiamata sola a mdls per tutte; ricordate 10 minuti. */
export async function listApps(): Promise<AppInfo[]> {
  if (apps && Date.now() - apps.at < 600_000) return apps.list;
  const paths: string[] = [];
  for (const dir of APP_DIRS) {
    try {
      for (const f of readdirSync(dir)) if (f.endsWith(".app")) paths.push(join(dir, f));
    } catch {
      /* cartella che non c'è */
    }
  }
  const r = paths.length ? await sh(["mdls", "-raw", "-name", "kMDItemCFBundleIdentifier", "-name", "kMDItemDisplayName", ...paths], 20_000) : { out: "" };
  const vals = r.out.split("\0");
  const seen = new Set<string>();
  const list: AppInfo[] = [];
  paths.forEach((path, i) => {
    const bundleId = vals[i * 2];
    const name = (vals[i * 2 + 1] || path.split("/").pop()!).replace(/\.app$/, "");
    // "(null)" = Spotlight non la conosce: senza bundle id non la si può aprire con open -b
    if (!bundleId || bundleId === "(null)" || !BUNDLE.test(bundleId) || seen.has(bundleId)) return;
    seen.add(bundleId);
    list.push({ name, bundleId, path });
  });
  list.sort((a, b) => a.name.localeCompare(b.name, "it"));
  apps = { at: Date.now(), list };
  return list;
}

// icone: NSWorkspace via JavaScript for Automation (funziona anche con le icone in Assets.car), poi 128 px con sips.
// Una alla volta per app, salvate su disco: la seconda volta escono subito.
const ICON_JXA = `ObjC.import("AppKit");
function run(a) {
  var img = $.NSWorkspace.sharedWorkspace.iconForFile(a[0]);
  var rep = $.NSBitmapImageRep.imageRepWithData(img.TIFFRepresentation);
  rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $()).writeToFileAtomically(a[1], true);
}`;
const making = new Map<string, Promise<string | null>>();
let busy = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  // al massimo due osascript insieme: la griglia delle app chiede decine di icone in un colpo
  if (busy >= 2) await new Promise<void>((r) => waiting.push(r));
  busy++;
  try {
    return await fn();
  } finally {
    busy--;
    waiting.shift()?.();
  }
}

export async function appIcon(bundleId: string): Promise<string | null> {
  if (!BUNDLE.test(bundleId)) return null;
  const file = join(ICONS, `${bundleId}.png`);
  if (existsSync(file)) return file;
  if (!making.has(bundleId)) {
    making.set(
      bundleId,
      slot(async () => {
        const a = (await listApps()).find((x) => x.bundleId === bundleId);
        if (!a) return null;
        mkdirSync(ICONS, { recursive: true });
        const big = `${file}.big.png`;
        const r1 = await sh(["osascript", "-l", "JavaScript", "-e", ICON_JXA, a.path, big], 15_000);
        if (r1.code !== 0 || !existsSync(big)) return null;
        const r2 = await sh(["sips", "-Z", "128", big, "--out", file], 15_000);
        await sh(["rm", "-f", big]);
        return r2.code === 0 && existsSync(file) ? file : null;
      }).finally(() => making.delete(bundleId)),
    );
  }
  return making.get(bundleId)!;
}

let shortcutsCache: { at: number; list: string[] } | null = null;
/** I Comandi Rapidi dell'utente (app Comandi Rapidi), per sceglierli da una lista invece di scriverne il nome. */
export async function listShortcuts(): Promise<string[]> {
  if (shortcutsCache && Date.now() - shortcutsCache.at < 60_000) return shortcutsCache.list;
  const r = await sh(["shortcuts", "list"], 15_000);
  if (r.code !== 0) throw new CliError(`shortcuts list: ${(r.err || r.out).trim().slice(0, 200)}`);
  const list = r.out.split("\n").map((s) => s.trim()).filter(Boolean).sort((a, b) => a.localeCompare(b, "it"));
  shortcutsCache = { at: Date.now(), list };
  return list;
}

// ------------------------------------------------------------------ premere un tasto

/** Musica e volume passano dal modulo audio (hub/media.ts) come farebbe il telefono: uno stato solo, lì. */
async function audio(path: string, payload?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const u = new URL(`http://hub${path}`);
  const req = new Request(u, payload ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } : undefined);
  const res = await mediaApi(req, u);
  if (!res) throw new CliError("audio non disponibile");
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new CliError(String(data.error ?? `audio: ${res.status}`));
  return data;
}

const tail = (s: string, n = 4000) => (s.length > n ? `…${s.slice(-n)}` : s);
/** Un comando che dopo un minuto gira ancora (un server, un watch) continua da solo: il tasto dice "partito". */
const COMMAND_WAIT = 60_000;
const COMMAND_MAX = 30 * 60_000;

async function runCommand(command: string, cwd?: string): Promise<RunResult> {
  const dir = cwd ? cwd.replace(/^~(?=\/|$)/, homedir()) : homedir();
  if (!existsSync(dir)) throw new BadRequest(`la cartella ${cwd} non esiste`);
  // shell di login: stesso PATH del Terminale (Homebrew, nvm, bun…)
  const p = Bun.spawn(["/bin/zsh", "-lc", command], { cwd: dir, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const killer = setTimeout(() => p.kill(), COMMAND_MAX);
  let out = "";
  const read = async (s: ReadableStream<Uint8Array>) => {
    const dec = new TextDecoder();
    for await (const chunk of s) out = tail(out + dec.decode(chunk, { stream: true }), 20_000);
  };
  const done = Promise.all([read(p.stdout), read(p.stderr), p.exited]).then(([, , code]) => (clearTimeout(killer), code));
  const code = await Promise.race([done, Bun.sleep(COMMAND_WAIT).then(() => null)]);
  if (code === null) return { ok: true, running: true, message: "Partito: gira ancora sul Mac", output: tail(out.trim()) };
  return { ok: code === 0, message: code === 0 ? "Fatto" : `Finito con errore (codice ${code})`, output: tail(out.trim()) };
}

export async function runKey(pageId: string, keyId: string): Promise<RunResult> {
  const deck = await readDeck();
  const found = deck.pages.find((p) => p.id === pageId)?.items.find((x) => x.id === keyId);
  if (!found || found.kind === "widget") throw new BadRequest("tasto non trovato: aggiorna la pagina");
  return runAction((found as Key).action);
}

/** Quello che fa un tasto, anche senza tasto: Parla lo usa per «pausa», «volume su», «apri WhatsApp» (hub/voice.ts). */
export async function runAction(a: Action): Promise<RunResult> {
  switch (a.type) {
    case "app": {
      const r = await sh(["open", "-b", a.bundleId]);
      if (r.code !== 0) throw new CliError(`${a.name} non si apre: ${r.err.trim().slice(0, 200)}`);
      return { ok: true, message: `${a.name} aperta` };
    }
    case "url": {
      const r = await sh(["open", a.url]);
      if (r.code !== 0) throw new CliError(`non si apre: ${r.err.trim().slice(0, 200)}`);
      return { ok: true, message: "Aperto sul Mac" };
    }
    case "shortcut": {
      const r = await sh(["shortcuts", "run", a.name], 120_000);
      if (r.code !== 0) throw new CliError(`"${a.name}": ${(r.err || r.out).trim().slice(0, 300) || `codice ${r.code}`}`);
      return { ok: true, message: `"${a.name}" eseguito`, output: tail(r.out.trim()) || undefined };
    }
    case "command":
      return runCommand(a.command, a.cwd);
    case "media": {
      await audio("/api/media/command", { action: a.what });
      const said = { toggle: "Play / pausa", next: "Brano successivo", previous: "Brano precedente", shuffle: "Casuale", repeat: "Ripeti", back15: "−15 secondi", skip15: "+15 secondi" };
      return { ok: true, message: said[a.what] };
    }
    case "volume": {
      const v = await audio("/api/volume");
      if (a.what === "panic") {
        // muto d'emergenza: altoparlanti e microfono insieme (un secondo tocco li riaccende tutti e due)
        const on = !(v.muted && v.inputMuted);
        await audio("/api/volume", { muted: on, inputMuted: on });
        return { ok: true, message: on ? "Muto: audio e microfono spenti" : "Audio e microfono riaccesi" };
      }
      if (a.what === "mute") {
        const r = await audio("/api/volume", { muted: !v.muted });
        return { ok: true, message: r.muted ? "Audio muto" : "Audio acceso" };
      }
      const level = Math.max(0, Math.min(100, Number(v.output ?? 0) + (a.what === "up" ? 6 : -6)));
      await audio("/api/volume", { output: level, ...(a.what === "up" && v.muted ? { muted: false } : {}) });
      return { ok: true, message: `Volume ${level}` };
    }
    case "mic": {
      const v = await audio("/api/volume");
      const r = await audio("/api/volume", { inputMuted: !v.inputMuted });
      return { ok: true, message: r.inputMuted ? "Microfono spento" : "Microfono acceso" };
    }
    case "system": {
      if (a.what === "lock") return (await lockScreen(), { ok: true, message: "Mac bloccato" });
      if (a.what === "mission" || a.what === "expose" || a.what === "desktop" || a.what === "launchpad") {
        await dock(a.what);
        return { ok: true, message: "" };
      }
      const r = await sh(["pmset", a.what === "sleep" ? "sleepnow" : "displaysleepnow"]);
      if (r.code !== 0) throw new CliError(`pmset: ${r.err.trim().slice(0, 200)}`);
      return { ok: true, message: a.what === "sleep" ? "Il Mac va in stop" : "Schermo spento" };
    }
    case "brightness": {
      const now = await brightness();
      const next = await brightness(now + (a.what === "up" ? 10 : -10));
      return { ok: true, message: `Luminosità ${next}%` };
    }
    case "agent-new": {
      await cli(["create-agent", a.agentId, "--project-id", a.projectId], 60_000);
      setTimeout(() => refreshInventory().catch(() => {}), 300);
      return { ok: true, message: "Nuova sessione aperta" };
    }
    case "agent-prompt": {
      await sendMessage(a.sessionId, { text: a.text, mode: a.mode });
      setTimeout(() => refreshInventory().catch(() => {}), 300);
      return { ok: true, message: a.mode === "queue" ? "Messo in coda" : "Mandato all'agente" };
    }
    case "page":
      return { ok: true, message: "" }; // lo fa il telefono
  }
}

// ------------------------------------------------------------------ rotte

const json = (data: unknown, status = 200) => Response.json(data, { status });
async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    return (await req.json()) as Record<string, unknown>;
  } catch {
    throw new BadRequest("JSON non valido");
  }
}

// ------------------------------------------------------------------ widget Comando: output aggiornato da solo

type Output = { output: string; code: number | null; at: number; ms: number; running: boolean; key: string };
const outputs = new Map<string, Output>();
const OUTPUT_TIMEOUT = 20_000;

/** L'output del comando di un widget: quello che c'è subito; se è vecchio (o `force`) lo rilancia dietro le quinte. */
export async function widgetOutput(pageId: string, widgetId: string, force = false): Promise<Output> {
  const deck = await readDeck();
  const w = deck.pages.find((p) => p.id === pageId)?.items.find((i) => i.id === widgetId);
  if (!w || w.kind !== "widget" || w.widget !== "command") throw new BadRequest("widget non trovato: aggiorna la pagina");
  const command = String(w.options?.command ?? "").trim();
  if (!command) return { output: "", code: null, at: 0, ms: 0, running: false, key: "" };
  const cwd = String(w.options?.cwd ?? "").trim();
  const every = Math.max(5, Math.min(86_400, Number(w.options?.interval) || 30)) * 1000;
  const key = `${command}\u0000${cwd}`;
  const id = `${pageId}/${widgetId}`;
  let cur = outputs.get(id);
  if (cur && cur.key !== key) cur = undefined; // il comando è cambiato: il risultato vecchio non vale
  if (!cur || (!cur.running && (force || Date.now() - cur.at >= every))) {
    const prev: Output = cur ?? { output: "", code: null, at: 0, ms: 0, running: false, key };
    outputs.set(id, { ...prev, running: true, key });
    const t0 = Date.now();
    void (async () => {
      const dir = cwd ? cwd.replace(/^~(?=\/|$)/, homedir()) : homedir();
      const p = Bun.spawn(["/bin/zsh", "-lc", command], { cwd: existsSync(dir) ? dir : homedir(), stdout: "pipe", stderr: "pipe", stdin: "ignore" });
      const kill = setTimeout(() => p.kill(), OUTPUT_TIMEOUT);
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      clearTimeout(kill);
      if (outputs.get(id)?.key !== key) return;
      const text = (out.trim() || err.trim()).slice(-4000);
      outputs.set(id, { output: text, code, at: Date.now(), ms: Date.now() - t0, running: false, key });
    })();
  }
  return outputs.get(id)!;
}

/**
 * Per una pagina del telefono ancora vecchia (prima della griglia v2) si aggiunge `keys`: i tasti di una cella nei
 * 18 posti in fila. Quella pagina legge `keys`, la nuova legge `items`; quando il telefono si ricarica sparisce.
 */
function withSlots(d: Deck): Deck & { pages: (Page & { keys: (Key | null)[] })[] } {
  return {
    ...d,
    pages: d.pages.map((p) => {
      const keys: (Key | null)[] = Array(SLOTS).fill(null);
      for (const it of p.items) if (it.kind !== "widget" && it.w === 1 && it.h === 1) keys[it.y * COLS + it.x] = it as Key;
      return { ...p, keys };
    }),
  };
}

export async function deckApi(req: Request, url: URL): Promise<Response | null> {
  const p = url.pathname;
  if (!p.startsWith("/api/deck")) return null;
  if (p === "/api/deck" && req.method === "GET") return json(withSlots(await readDeck()));
  if (p === "/api/deck" && req.method === "PUT") return json(withSlots(saveDeck((await body(req)) as unknown as Deck)));
  if (p === "/api/deck/run" && req.method === "POST") {
    const b = await body(req);
    return json(await runKey(id(b.pageId, "pagina"), id(b.keyId, "tasto")));
  }
  if (p === "/api/deck/apps" && req.method === "GET") return json((await listApps()).map(({ name, bundleId }) => ({ name, bundleId })));
  if (p === "/api/deck/output" && req.method === "GET") return json(await widgetOutput(id(url.searchParams.get("page"), "pagina"), id(url.searchParams.get("id"), "widget"), url.searchParams.get("force") === "1"));
  // dalla griglia "Tutte le app": solo app installate (l'id viene dall'elenco, non da quello che manda il telefono)
  if (p === "/api/deck/open" && req.method === "POST") {
    const b = bundle((await body(req)).bundleId);
    const a = (await listApps()).find((x) => x.bundleId === b);
    if (!a) throw new BadRequest("app non installata");
    const r = await sh(["open", "-b", b]);
    if (r.code !== 0) throw new CliError(`${a.name} non si apre`);
    return json({ ok: true, message: `${a.name} aperta` });
  }
  if (p === "/api/deck/shortcuts" && req.method === "GET") return json(await listShortcuts());
  if (p === "/api/deck/icon" && req.method === "GET") {
    const file = await appIcon(url.searchParams.get("bundle") ?? "");
    if (!file) return new Response("icona non trovata", { status: 404 });
    return new Response(Bun.file(file), { headers: { "content-type": "image/png", "cache-control": "max-age=604800" } });
  }
  return null;
}
