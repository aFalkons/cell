#!/usr/bin/env bun
/**
 * I comandi di Cell sul Mac. ./install.sh mette anche il comando `cell` (bin/cell), che va da qualunque cartella;
 * senza, dalla cartella del progetto si scrive `bun run <comando>`.
 *
 *   cell install              installa quello che manca, accende l'hub e collega il primo dispositivo (hub/install.ts)
 *   cell update               scarica la versione nuova e rifà install
 *   cell doctor               cosa c'è, cosa manca e come rimediare
 *   cell service              avvia l'hub adesso e a ogni accesso (launchd). --lan / --no-lan: anche la rete locale
 *   cell service:remove       lo toglie
 *   cell pair                 un codice e un QR per collegare un dispositivo; nel terminale aspetta che si colleghi
 *   cell devices              i dispositivi collegati
 *   cell revoke <nome|id>     ne toglie uno, o tutti con "tutti"
 *   cell open                 apre Cell nel browser di questo Mac
 *
 * Parla con l'hub acceso usando ~/.config/cell-agent/mac-key, che vale solo da questo Mac (hub/access.ts).
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CONFIG } from "./paths.ts";
import { parseStatus, planCert, tailscaleCli } from "./tls.ts";

export const ROOT = resolve(import.meta.dir, "..");
const LABEL = "it.cellagent.hub";
const PLIST = join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
export const LOG = join(homedir(), "Library/Logs/cell-hub.log");
const BIN = join(ROOT, "bin/cell");

const tty = !!process.stdout.isTTY;
/** C'è qualcuno davanti al terminale: si può aspettare un Invio. */
export const interactive = tty && !!process.stdin.isTTY;
const paint = (n: number) => (s: string) => (tty ? `\x1b[${n}m${s}\x1b[0m` : s);
export const [bold, dim, red, green, yellow, cyan] = [1, 2, 31, 32, 33, 36].map(paint);

export class Stop extends Error {}

/** È il nostro bin/cell (anche attraverso un link)? */
export function isOurs(path: string | null, bin = BIN): boolean {
  try {
    return !!path && realpathSync(path) === realpathSync(bin);
  } catch {
    return false;
  }
}
/** Come scrivere un comando a chi legge: `cell pair` se il comando cell è questo, se no `bun run pair`. */
export const cmd = (c: string) => (isOurs(Bun.which("cell")) ? `cell ${c}` : c === "install" ? "./install.sh" : `bun run ${c}`);

type Waited<T> = { value: T } | { skipped: true } | { timeout: true };
/**
 * Riprova check finché dà qualcosa. skip: Invio smette di aspettare (senza terminale si guarda una volta sola).
 * until: un'ora oltre la quale si smette.
 */
export async function waitFor<T>(check: () => Promise<T | null | undefined | false>, o: { every?: number; until?: number; skip?: boolean } = {}): Promise<Waited<T>> {
  let skipped = false;
  let wake = () => {};
  // L'Invio lo legge un `read` di bash: Bun non riesce ad ascoltare lo stdin quando è /dev/tty (curl | bash), perché
  // kqueue su macOS non lo accetta
  const reader = o.skip && interactive ? Bun.spawn(["/bin/bash", "-c", "read -r _"], { stdin: "inherit", stdout: "ignore", stderr: "ignore" }) : null;
  void reader?.exited.then((code) => {
    if (code !== 0) return;
    skipped = true;
    wake();
  });
  try {
    for (;;) {
      const v = await check().catch(() => null);
      if (v) return { value: v };
      if (skipped || (o.skip && !interactive && !o.until)) return { skipped: true };
      if (o.until && Date.now() >= o.until) return { timeout: true };
      await new Promise<void>((r) => {
        wake = r;
        setTimeout(r, o.every ?? 2000);
      });
    }
  } finally {
    reader?.kill();
  }
}

// ------------------------------------------------------------------ servizio (launchd)

/** Le variabili che l'hub si porta dietro nel plist. */
export const SERVICE_KEYS = ["HUB_LAN", "HUB_PORT", "HUB_TLS_PORT", "HUB_TAILSCALE", "WHISPER", "WHISPER_MODEL", "WHISPER_LANG", "GHOSTEX", "GHOSTEX_HOME", "CELL_CONFIG", "CELL_AGENDA_DIR", "CLAUDE_CONFIG_DIR", "VOICE_MODEL", "VOICE_CLAUDE_MODEL", "VOICE_TTS_VOICE", "VOICE_LOCALE"];

/** Le variabili del plist di adesso (vuoto se non c'è o non si legge). */
export function previousEnv(): Record<string, string> {
  if (!existsSync(PLIST)) return {};
  try {
    const r = Bun.spawnSync(["plutil", "-convert", "json", "-o", "-", PLIST], { stdout: "pipe", stderr: "ignore" });
    const env = JSON.parse(r.stdout.toString()).EnvironmentVariables;
    return env && typeof env === "object" ? env : {};
  } catch {
    return {};
  }
}

/**
 * Le variabili per il plist nuovo: quelle di prima restano, quelle nell'ambiente le cambiano (vuote le tolgono).
 * lan: true la accende, false la spegne, undefined la lascia com'era.
 */
export function serviceEnv(prev: Record<string, string>, env: Record<string, string | undefined>, lan: boolean | undefined, path: string): Record<string, string> {
  const out: Record<string, string> = { PATH: path };
  for (const k of SERVICE_KEYS) {
    const v = k in env ? env[k] : prev[k];
    if (v) out[k] = v;
  }
  if (lan === true) out.HUB_LAN = "1";
  if (lan === false) delete out.HUB_LAN;
  return out;
}

const PORT = Number(process.env.HUB_PORT || previousEnv().HUB_PORT || 8787);

export const GHOSTEX_IN_APP = "/Applications/Ghostex.app/Contents/Resources/CLI/ghostex";
/** Il comando ghostex: GHOSTEX, quello nel PATH, o quello dentro l'app. */
export function ghostexCli(): string | null {
  const forced = process.env.GHOSTEX;
  if (forced) return Bun.which(forced) ?? null;
  return Bun.which("ghostex") ?? (existsSync(GHOSTEX_IN_APP) ? GHOSTEX_IN_APP : null);
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function plist(o: { bun: string; root: string; log: string; env: Record<string, string> }): string {
  const str = (s: string) => `<string>${xml(s)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- L'hub di Cell. Scritto da "cell service" (o "bun run service"): per cambiarlo si rilancia quello. -->
<plist version="1.0">
<dict>
  <key>Label</key>${str(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${str(o.bun)}
    ${str(join(o.root, "hub/server.ts"))}
  </array>
  <key>WorkingDirectory</key>${str(o.root)}
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(o.env)
  .map(([k, v]) => `    <key>${xml(k)}</key>${str(v)}`)
  .join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key>${str(o.log)}
  <key>StandardErrorPath</key>${str(o.log)}
</dict>
</plist>
`;
}

const launchctl = (...args: string[]) => Bun.spawnSync(["launchctl", ...args], { stdout: "ignore", stderr: "pipe" });
const gui = `gui/${process.getuid?.() ?? 501}`;

export async function service(o: { lan?: boolean; quiet?: boolean } = {}) {
  const ghostex = ghostexCli();
  if (!ghostex) throw new Stop(`Manca Ghostex, e senza Cell non può funzionare. Lo installa: ${cmd("install")}`);
  if (!existsSync(join(ROOT, "shell/web/dist/index.html"))) throw new Stop(`L'interfaccia non è compilata. Prima: ${cmd("install")}`);
  const path = [...new Set([dirname(ghostex), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":");
  const env = serviceEnv(previousEnv(), process.env, o.lan, path);
  // il comando dentro l'app non è nel PATH di nessuno: glielo si dice
  if (ghostex === GHOSTEX_IN_APP && !env.GHOSTEX) env.GHOSTEX = ghostex;
  mkdirSync(dirname(PLIST), { recursive: true });
  writeFileSync(PLIST, plist({ bun: process.execPath, root: ROOT, log: LOG, env }));
  launchctl("bootout", `${gui}/${LABEL}`); // se c'era già
  let r = launchctl("bootstrap", gui, PLIST);
  for (let i = 0; r.exitCode !== 0 && i < 10; i++) {
    await Bun.sleep(500); // launchd ci mette un attimo a lasciare andare quello di prima
    r = launchctl("bootstrap", gui, PLIST);
  }
  if (r.exitCode !== 0) throw new Stop(`launchctl: ${r.stderr.toString().trim()}`);
  const port = Number(env.HUB_PORT || 8787);
  for (let i = 0; i < 20; i++) {
    if (await alive(port)) {
      if (env.HUB_LAN) console.log(yellow("  Aperto anche alla rete locale, dove l'http viaggia in chiaro: usalo solo su reti di cui ti fidi."));
      if (o.quiet) return;
      console.log(`${green("L'hub è acceso")} e riparte a ogni accesso. Log: ${LOG}`);
      return console.log(`Adesso collega un dispositivo: ${cmd("pair")}`);
    }
    await Bun.sleep(500);
  }
  throw new Stop(`L'hub non risponde. Guarda il log: tail -50 ${LOG}`);
}

function removeService() {
  launchctl("bootout", `${gui}/${LABEL}`);
  rmSync(PLIST, { force: true });
  console.log("Servizio tolto. Dispositivi e impostazioni restano in ~/.config/cell-agent: per cancellarli, rimuovi quella cartella.");
}

export const alive = (port = PORT) =>
  fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) }).then(
    async (r) => r.ok && ((await r.json()) as { product?: string }).product === "cell-hub",
    () => false,
  );

// ------------------------------------------------------------------ hub

type Addresses = { https: string | null; http: string | null; local: string };
type Listed = { id: string; name: string; ip: string | null; lastSeen: number; online: boolean };
export type DevicesState = { devices: Listed[]; addresses: Addresses; voice?: boolean };

export async function ask<T>(path: string, data?: unknown): Promise<T> {
  const key = join(CONFIG, "mac-key");
  if (!existsSync(key)) throw new Stop(`L'hub non è mai partito. Avvialo con: ${cmd("service")}`);
  let r: Response;
  try {
    r = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: data ? "POST" : "GET",
      headers: { authorization: `Bearer ${readFileSync(key, "utf8").trim()}`, "content-type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Stop(`L'hub non risponde sulla porta ${PORT}. Avvialo con: ${cmd("service")}`);
  }
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Stop(j.error ?? `L'hub ha risposto ${r.status}`);
  return j;
}

/** Due righe di punti per ogni riga di testo, sempre nero su bianco, qualunque sia il tema del terminale. */
function drawQr(rows: string[]): string {
  const at = (y: number, x: number) => rows[y]?.[x] === "1";
  let out = "";
  for (let y = 0; y < rows.length; y += 2) {
    let line = "";
    for (let x = 0; x < rows.length; x++) line += at(y, x) ? (at(y + 1, x) ? "█" : "▀") : at(y + 1, x) ? "▄" : " ";
    out += `  \x1b[38;2;0;0;0;48;2;255;255;255m${line}\x1b[0m\n`;
  }
  return out;
}

/**
 * Un codice e un QR per collegare un dispositivo. wait: resta ad aspettare che si colleghi (Invio smette) e quando il
 * codice scade ne fa un altro. Senza terminale stampa e basta, così uno script può leggere il codice.
 */
export async function pair(wait = interactive): Promise<string | null> {
  const known = new Set((await ask<DevicesState>("/api/devices")).devices.map((d) => d.id));
  for (;;) {
    const { code, until, addresses: a, qr } = await ask<{ code: string; until: number; addresses: Addresses; qr: string[] | null }>("/api/devices/code", {});
    const shown = `${code.slice(0, 4)}-${code.slice(4)}`;
    const site = a.https ?? a.http;
    console.log(`\n  Codice: ${bold(shown)}   ${dim("vale 5 minuti, una volta sola")}\n`);
    if (!site) {
      console.log(yellow("  Tailscale non è attivo su questo Mac: gli altri dispositivi non possono raggiungerlo."));
      console.log(`  ${dim(`Accendilo, poi rifai ${cmd("pair")}.`)}\n`);
      return null;
    }
    if (tty && qr) console.log(drawQr(qr));
    console.log(`  Telefono, iPad, computer   inquadra il QR, oppure apri ${bold(site)} e scrivi il codice`);
    console.log(dim("                             serve Tailscale acceso anche lì, con lo stesso account"));
    if (!a.https) console.log(`  ${yellow("Senza i certificati HTTPS di Tailscale non si può dettare.")} ${dim(`Li attiva: ${cmd("install")}`)}`);
    if (a.http) console.log(dim(`  App Android                indirizzo ${a.http} e il codice, oppure col cavo:\n                             adb shell am start -n it.cellagent.shell/.SetupActivity --es hub ${a.http} --es code ${code}`));
    if (!wait) {
      console.log("");
      return null;
    }
    console.log(dim("\n  Aspetto che si colleghi… Invio per chiudere."));
    const r = await waitFor(async () => (await ask<DevicesState>("/api/devices")).devices.find((d) => !known.has(d.id)), { every: 1500, until, skip: true });
    if ("value" in r) {
      console.log(`\n  ${green("✓")} Collegato: ${bold(r.value.name)}\n`);
      return r.value.name;
    }
    if ("skipped" in r) return null;
    console.log(dim("\n  Il codice è scaduto: eccone un altro."));
  }
}

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 2 ? "adesso" : m < 90 ? `${m} min fa` : m < 2880 ? `${Math.round(m / 60)} ore fa` : `${Math.round(m / 1440)} giorni fa`;
};

async function devices() {
  const { devices: list } = await ask<DevicesState>("/api/devices");
  if (!list.length) return console.log(`Nessun dispositivo collegato. Per collegarne uno: ${cmd("pair")}`);
  for (const d of list)
    console.log(`${d.online ? green("●") : dim("○")} ${bold(d.name.padEnd(24))} ${dim(d.id.padEnd(11))} ${(d.ip ?? "—").padEnd(16)} ${d.online ? "collegato ora" : `visto ${ago(d.lastSeen)}`}`);
}

async function revoke(which: string | undefined) {
  if (!which) throw new Stop(`Quale? ${cmd("revoke")} <nome|id>, oppure "tutti". L'elenco: ${cmd("devices")}`);
  const { devices: list } = await ask<DevicesState>("/api/devices");
  const all = which === "tutti" || which === "all";
  const hit = all ? list : list.filter((d) => d.id === which || d.name.toLowerCase() === which.toLowerCase());
  if (!hit.length) throw new Stop(`Nessun dispositivo "${which}". L'elenco: ${cmd("devices")}`);
  if (!all && hit.length > 1) throw new Stop(`Ce ne sono ${hit.length} con questo nome: usa l'id (${hit.map((d) => d.id).join(", ")})`);
  for (const d of hit) {
    await ask("/api/devices/revoke", { id: d.id });
    console.log(`Tolto: ${d.name}`);
  }
}

async function openHere() {
  const { code, addresses: a } = await ask<{ code: string; addresses: Addresses }>("/api/devices/code", {});
  Bun.spawnSync(["open", `${a.local}/#pair=${code}`]);
}

// ------------------------------------------------------------------ doctor

export async function out(cmd: string[]): Promise<string | null> {
  try {
    const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore", stdin: "ignore", env: { ...process.env, TAILSCALE_BE_CLI: "1" } });
    const t = setTimeout(() => p.kill(), 15_000);
    const text = await new Response(p.stdout).text();
    clearTimeout(t);
    return (await p.exited) === 0 ? text : null;
  } catch {
    return null;
  }
}

async function doctor() {
  let missing = 0;
  const need = (ok: boolean, what: string, fix: string) => {
    if (!ok) missing++;
    console.log(`  ${ok ? green("✓") : red("✗")} ${what}${ok ? "" : `\n      ${fix}`}`);
  };
  const nice = (ok: boolean, what: string, fix: string) => console.log(`  ${ok ? green("✓") : yellow("–")} ${what}${ok ? "" : `\n      ${dim(fix)}`}`);
  const install = `${cmd("install")} lo installa`;

  console.log(bold("\nServe per funzionare"));
  need(process.platform === "darwin", "macOS", "L'hub gira solo su Mac.");
  need(Bun.semver.satisfies(Bun.version, ">=1.3.5"), `Bun ${Bun.version}`, "Serve Bun 1.3.5 o più recente: bun upgrade");
  const ghostex = ghostexCli();
  need(!!ghostex, "Ghostex", `${install}: senza, Cell non ha agenti da comandare.`);
  // la risposta contiene un token: si guarda solo se c'è
  if (ghostex) need(!!(await out([ghostex, "server", "endpoint"]))?.includes("authToken"), "Ghostex risponde", "Apri l'app Ghostex su questo Mac e riprova.");
  need(existsSync(join(ROOT, "shell/web/node_modules/temporal-polyfill")), "Dipendenze installate", cmd("install"));
  need(existsSync(join(ROOT, "shell/web/dist/index.html")), "Interfaccia compilata", cmd("install"));
  const ts = tailscaleCli();
  const status = ts ? parseStatus((await out([ts, "status", "--json"])) ?? "") : null;
  need(!!ts, "Tailscale", `${install}. Serve anche sul telefono o sul tablet, con lo stesso account.`);
  if (ts) need(status?.BackendState === "Running", "Tailscale collegato", "Apri Tailscale e accedi.");
  need(await alive(), "Hub acceso", cmd("service"));

  console.log(bold("\nServe per una parte delle funzioni"));
  const plan = planCert(status);
  nice("domain" in plan, "Certificati HTTPS di Tailscale: dettare da telefono e iPad", `${cmd("install")} ti porta alla pagina giusta`);
  const env = serviceEnv(previousEnv(), process.env, undefined, "");
  const model = [env.WHISPER_MODEL, join(CONFIG, "whisper.bin")].some((m) => m && existsSync(m));
  nice(!!Bun.which(env.WHISPER || "whisper-cli") && model, "Dettatura (whisper.cpp e un modello)", `${cmd("install")} li installa`);
  const talkModel = (await import("./voice.ts")).modelFile();
  const llama = !!Bun.which("llama-server") || existsSync("/opt/homebrew/bin/llama-server");
  nice(llama && !!talkModel && existsSync("/usr/bin/swiftc"), "Parla: conversazione a voce (llama.cpp, un modello, Swift)", existsSync("/usr/bin/swiftc") ? `${cmd("install")} li installa` : "xcode-select --install");
  nice(!!Bun.which("media-control"), "Musica: cosa suona", install);
  nice(!!Bun.which("SwitchAudioSource"), "Musica: scelta dell'uscita audio", install);
  nice(existsSync("/usr/bin/swiftc") && !!(await out(["xcode-select", "-p"])), "Blocco schermo, luminosità, appunti condivisi", "xcode-select --install");
  nice(!!Bun.which("gh") && (await out(["gh", "auth", "token"])) !== null, "Widget GitHub", "brew install gh && gh auth login");
  nice(!!Bun.which("docker"), "Widget Docker", "Installa Docker Desktop");
  console.log(missing ? red(`\n${missing === 1 ? "Manca una cosa necessaria." : `Mancano ${missing} cose necessarie.`}\n`) : green("\nTutto pronto.\n"));
  process.exitCode = missing ? 1 : 0;
}

// ------------------------------------------------------------------

const HELP = `Comandi di Cell:
  install            installa quello che manca, accende l'hub e collega il primo dispositivo
  update             scarica la versione nuova e rifà install
  pair               collega un dispositivo (codice e QR)
  devices            i dispositivi collegati
  revoke <nome|id>   ne toglie uno, o tutti con "tutti"
  doctor             cosa c'è, cosa manca e come rimediare
  open               apre Cell nel browser di questo Mac
  service [--lan|--no-lan]   riaccende l'hub
  service:remove     spegne l'hub e lo toglie dall'avvio`;

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  const commands: Record<string, () => unknown> = {
    install: async () => (await import("./install.ts")).install({ update: rest.includes("--update") }),
    update: async () => (await import("./install.ts")).update(),
    doctor,
    service: () => service({ lan: rest.includes("--lan") ? true : rest.includes("--no-lan") ? false : undefined }),
    "service:remove": removeService,
    pair: () => pair(),
    devices,
    revoke: () => revoke(rest.join(" ") || undefined),
    open: openHere,
  };
  const run = commands[command ?? ""];
  if (!run) {
    console.log(HELP);
    process.exit(command && !["help", "-h", "--help"].includes(command) ? 1 : 0);
  }
  try {
    await run();
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    console.error(red(e.message));
    process.exit(1);
  }
}
