/**
 * `cell install`, e ./install.sh che prima mette Homebrew e Bun: installa quello che manca, accende l'hub e collega il
 * primo dispositivo. Si può rilanciare: ogni passo guarda prima se c'è già e allora non tocca niente. Dove servono le
 * mani di chi installa (accedere a Tailscale, Enable HTTPS) apre la pagina giusta e aspetta; Invio salta.
 *
 * `cell update`: git pull, poi di nuovo tutto questo con il codice appena scaricato, senza il collegamento.
 *
 * I comandi di Homebrew sono quelli scritti nel README; il modello della dettatura è lo stesso del README, e si
 * riconosce dall'intestazione dei file ggml ("lmgg"), così un download a metà o una pagina d'errore non passano.
 */

import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readlinkSync, readSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { ask, bold, cmd, cyan, dim, type DevicesState, ghostexCli, green, interactive, isOurs, out, pair, previousEnv, ROOT, service, serviceEnv, Stop, waitFor, yellow } from "./cell.ts";
import { CONFIG, macLanguage } from "./paths.ts";
import { HTTPS_OFF, parseStatus, planCert, tailscaleCli, type TsStatus } from "./tls.ts";
import { MODEL_FILES, MODELS_DIR } from "./voice.ts";

export const MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin";
/** il cervello di Parla: il primo di MODEL_FILES, quello che l'hub preferisce */
export const TALK_MODEL_URL = `https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512-GGUF/resolve/main/${MODEL_FILES[0]}`;
const GHOSTEX_MIN = "13.6.0";
const GHOSTEX_PLIST = "/Applications/Ghostex.app/Contents/Info.plist";

const head = (t: string) => console.log(`\n${bold(t)}`);
const ok = (t: string) => console.log(`  ${green("✓")} ${t}`);
const doing = (t: string) => console.log(`  ${cyan("→")} ${t}`);
const warn = (t: string) => console.log(`  ${yellow("!")} ${t}`);
const hint = (t: string) => console.log(dim(`    ${t}`));

/** Quello che resta da fare a mano: si dice alla fine, tutto insieme (con il nome dei comandi di quel momento). */
const later: (() => string)[] = [];

/** Un comando con l'uscita sul terminale (quiet: solo se va male). */
async function run(command: string[], o: { cwd?: string; quiet?: boolean } = {}): Promise<boolean> {
  const env = { ...process.env, HOMEBREW_NO_ENV_HINTS: "1" };
  if (!o.quiet) return (await Bun.spawn(command, { cwd: o.cwd, env, stdio: ["inherit", "inherit", "inherit"] }).exited) === 0;
  const p = Bun.spawn(command, { cwd: o.cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [so, se, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) process.stdout.write(so + se);
  return code === 0;
}

const brewPath = () => Bun.which("brew") ?? ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find((b) => existsSync(b)) ?? null;
async function brew(...args: string[]): Promise<boolean> {
  const b = brewPath();
  if (!b) throw new Stop("Manca Homebrew: lancia ./install.sh dalla cartella di Cell, che lo installa.");
  return run([b, ...args]);
}

function magic(path: string, min: number): string | null {
  try {
    if (statSync(path).size < min) return null;
    const fd = openSync(path, "r");
    const b = Buffer.alloc(4);
    readSync(fd, b, 0, 4, 0);
    closeSync(fd);
    return b.toString("latin1");
  } catch {
    return null;
  }
}

/** Un file di modello di whisper.cpp intero: abbastanza grande e con l'intestazione ggml. */
export const isModel = (path: string): boolean => magic(path, 30_000_000) === "lmgg";
/** Un modello di llama.cpp intero (gguf). */
export const isGguf = (path: string): boolean => magic(path, 500_000_000) === "GGUF";

/** "it" → "italiano"; "auto" → "riconosciuta ogni volta". */
export function languageName(code: string): string {
  if (code === "auto") return "riconosciuta ogni volta";
  try {
    return (new Intl.DisplayNames(["it"], { type: "language" }).of(code) ?? code).toLocaleLowerCase("it");
  } catch {
    return code;
  }
}

const tsStatus = async (): Promise<TsStatus | null> => {
  const ts = tailscaleCli();
  return ts ? parseStatus((await out([ts, "status", "--json"])) ?? "") : null;
};

// ------------------------------------------------------------------ i passi

async function ghostex() {
  head("Ghostex");
  let gx = ghostexCli();
  let fresh = false;
  if (!gx) {
    doing("Lo installo");
    if (!(await brew("install", "--cask", "ghostex"))) throw new Stop("Ghostex non si è installato: scaricalo da https://ghostex.dev e rilancia.");
    fresh = true;
    gx = ghostexCli();
    if (!gx) throw new Stop("Ghostex è installato ma non trovo il suo comando: aprilo una volta e rilancia.");
  }
  const cli = gx;
  // la risposta contiene un token: si guarda solo se c'è
  const responds = async () => !!(await out([cli, "server", "endpoint"]))?.includes("authToken");
  if (!(await responds())) {
    doing("Lo apro");
    Bun.spawnSync(["open", "-a", "Ghostex"]);
    const r = await waitFor(responds, { every: 2000, until: Date.now() + 90_000, skip: true });
    if (!("value" in r)) {
      warn("Ghostex non risponde ancora. Cell lo aspetta: quando lo apri, si collega da solo.");
      later.push(() => "Apri Ghostex su questo Mac.");
    }
  }
  const v = (await out(["plutil", "-extract", "CFBundleShortVersionString", "raw", "-o", "-", GHOSTEX_PLIST]))?.trim();
  if (v && Bun.semver.order(v, GHOSTEX_MIN) < 0) {
    warn(`Ghostex ${v} è vecchio: serve la ${GHOSTEX_MIN} o più recente.`);
    later.push(() => "Aggiorna Ghostex dal suo menu. Chiude gli agenti aperti: fallo quando hanno finito.");
  } else ok(v ? `Ghostex ${v}` : "Ghostex");
  if (fresh) later.push(() => "Apri Ghostex, aggiungi un progetto e avvia un agente: Cell ti fa vedere e comandare quelli.");
}

async function tailscale(): Promise<TsStatus | null> {
  head("Tailscale");
  if (!tailscaleCli()) {
    doing("Lo installo (può chiedere la password del Mac)");
    if (!(await brew("install", "--cask", "tailscale-app")) || !tailscaleCli()) throw new Stop("Tailscale non si è installato: scaricalo da https://tailscale.com/download e rilancia.");
  }
  let st = await tsStatus();
  if (st?.BackendState !== "Running") {
    if (!interactive) {
      warn("Tailscale non è collegato: senza, Cell si apre solo da questo Mac.");
      later.push(() => `Accedi a Tailscale, poi rilancia ${cmd("install")}.`);
      return null;
    }
    Bun.spawnSync(["open", "-a", "Tailscale"]);
    doing("Accedi a Tailscale: nella finestra che si è aperta, o dalla sua icona nella barra dei menu");
    hint("Se macOS chiede di consentire una configurazione VPN o un'estensione, consenti.");
    hint("Usa lo stesso account che userai sul telefono. Aspetto… Invio per saltare.");
    const r = await waitFor(
      async () => {
        st = await tsStatus();
        return st?.BackendState === "Running";
      },
      { every: 2000, skip: true },
    );
    if (!("value" in r)) {
      warn("Senza Tailscale, Cell si apre solo da questo Mac.");
      later.push(() => `Accedi a Tailscale, poi rilancia ${cmd("install")}.`);
      return null;
    }
  }
  const name = st?.Self?.DNSName?.split(".")[0];
  ok(name ? `Collegato: questo Mac è ${name}` : "Collegato");
  return st;
}

/** I certificati https di Tailscale: senza, i browser non danno il microfono alla pagina. */
async function https(st: TsStatus | null): Promise<boolean> {
  head("HTTPS, per dettare dal telefono");
  if (!st) {
    warn("Serve Tailscale.");
    return false;
  }
  const plan = planCert(st);
  if ("domain" in plan) {
    ok(`Certificati attivi per ${plan.domain}`);
    return true;
  }
  if (plan.wait !== HTTPS_OFF || !interactive) {
    warn(plan.wait === HTTPS_OFF ? "Certificati non attivi: senza https il telefono non dà il microfono a Cell." : plan.wait);
    later.push(() => `Per dettare: Enable HTTPS su login.tailscale.com/admin/dns, poi rilancia ${cmd("install")}.`);
    return false;
  }
  Bun.spawnSync(["open", "https://login.tailscale.com/admin/dns"]);
  doing("Nella pagina che si è aperta premi Enable HTTPS, in fondo. Si fa una volta sola.");
  hint("Il nome del Mac in Tailscale finirà nel registro pubblico dei certificati.");
  hint("Aspetto… Invio per saltare.");
  const r = await waitFor(
    async () => {
      const p = planCert(await tsStatus());
      return "domain" in p ? p.domain : null;
    },
    { every: 3000, skip: true },
  );
  if ("value" in r) {
    ok(`Certificati attivi per ${r.value}`);
    return true;
  }
  warn("Senza https il telefono non dà il microfono a Cell. Tutto il resto funziona.");
  later.push(() => `Per dettare: Enable HTTPS su login.tailscale.com/admin/dns, poi rilancia ${cmd("install")}.`);
  return false;
}

async function ui() {
  head("Interfaccia");
  const web = join(ROOT, "shell/web");
  if (!(await run([process.execPath, "install", "--frozen-lockfile"], { cwd: web, quiet: true }))) throw new Stop("bun install non è riuscito: guarda sopra.");
  if (!(await run([process.execPath, "run", "build"], { cwd: web, quiet: true }))) throw new Stop("La compilazione non è riuscita: guarda sopra.");
  ok("Dipendenze installate e interfaccia compilata");
}

/** Il download riprende da dove si era fermato; il file prende il suo nome solo quando è intero. */
async function download(url: string, to: string, whole: (path: string) => boolean = isModel): Promise<boolean> {
  mkdirSync(dirname(to), { recursive: true });
  const part = `${to}.part`;
  const curl = (resume: boolean) => run(["curl", "-fL", "--retry", "3", "--progress-bar", ...(resume ? ["-C", "-"] : []), "-o", part, url]);
  const resumed = existsSync(part);
  let done = await curl(resumed);
  if (!done && resumed) {
    rmSync(part, { force: true });
    done = await curl(false);
  }
  if (!done) return false;
  if (!whole(part)) {
    rmSync(part, { force: true });
    return false;
  }
  rmSync(to, { force: true }); // anche un link rotto
  renameSync(part, to);
  return true;
}

async function voice() {
  head("Dettatura");
  // quelle che userà l'hub: le sue variabili di prima, cambiate da quelle di adesso
  const env = serviceEnv(previousEnv(), process.env, undefined, "");
  if (!Bun.which(env.WHISPER || "whisper-cli")) {
    doing("Installo whisper.cpp: trascrive la voce su questo Mac, senza mandarla fuori");
    if (!(await brew("install", "whisper.cpp"))) {
      warn("whisper.cpp non si è installato: la dettatura resta spenta.");
      later.push(() => `Per dettare rilancia ${cmd("install")}.`);
      return;
    }
  }
  const model = env.WHISPER_MODEL || join(CONFIG, "whisper.bin");
  if (!isModel(model)) {
    if (env.WHISPER_MODEL) {
      warn(`WHISPER_MODEL non è un modello di whisper.cpp: ${model}`);
      return;
    }
    doing("Scarico il modello: circa 570 MB, una volta sola");
    if (!(await download(process.env.WHISPER_URL || MODEL_URL, model))) {
      warn("Il download non è riuscito.");
      later.push(() => `Per dettare rilancia ${cmd("install")}: riprende il download da dove si è fermato.`);
      return;
    }
  }
  const lang = env.WHISPER_LANG || macLanguage() || "auto";
  ok(`Pronta. Lingua: ${languageName(lang)}${env.WHISPER_LANG ? "" : ", quella del Mac"}`);
}

/** Parla, la conversazione a voce: llama.cpp e un modello piccolo (la voce e le orecchie sono quelle di macOS). */
async function talk() {
  head("Parla");
  if (!Bun.which("llama-server") && !existsSync("/opt/homebrew/bin/llama-server")) {
    doing("Installo llama.cpp: fa girare il modello su questo Mac");
    if (!(await brew("install", "llama.cpp"))) {
      warn("llama.cpp non si è installato: Parla resta spento.");
      later.push(() => `Per parlare con Cell rilancia ${cmd("install")}.`);
      return;
    }
  }
  if (process.env.VOICE_MODEL || MODEL_FILES.some((f) => isGguf(join(MODELS_DIR, f)))) return ok("Pronto: tocca Parla sulla Plancia");
  doing("Scarico il modello: circa 2 GB, una volta sola");
  if (!(await download(process.env.VOICE_MODEL_URL || TALK_MODEL_URL, join(MODELS_DIR, MODEL_FILES[0]), isGguf))) {
    warn("Il download non è riuscito.");
    later.push(() => `Per parlare con Cell rilancia ${cmd("install")}: riprende il download da dove si è fermato.`);
    return;
  }
  ok("Pronto: tocca Parla sulla Plancia");
}

async function extras() {
  head("Musica e tasti del Mac");
  const want = [
    ["media-control", "media-control"],
    ["SwitchAudioSource", "switchaudio-osx"],
  ]
    .filter(([bin]) => !Bun.which(bin))
    .map(([, formula]) => formula);
  if (want.length) doing(`Installo ${want.join(" e ")}`);
  if (want.length && !(await brew("install", ...want))) warn("Non è riuscito: il widget della musica farà meno cose.");
  else ok("Cosa suona, comandi della musica, uscita audio");
  if (!(await out(["xcode-select", "-p"]))) {
    warn("Mancano gli strumenti da riga di comando di Apple: niente blocco schermo, luminosità e appunti condivisi.");
    later.push(() => "Per blocco schermo, luminosità e appunti condivisi: xcode-select --install");
  }
}

/** Un link a bin/cell nella cartella dei comandi di Homebrew, che è nel PATH: `cell pair` da qualunque cartella. */
async function command() {
  head("Il comando cell");
  const bin = join(ROOT, "bin/cell");
  const found = Bun.which("cell");
  if (found && isOurs(found, bin)) return ok("cell pair, cell update, cell doctor… da qualunque cartella");
  const brewBin = brewPath();
  if (!brewBin) return warn("Senza Homebrew non so dove metterlo: usa bun run dalla cartella di Cell.");
  const link = join(dirname(brewBin), "cell");
  let old: string | null = null;
  try {
    if (lstatSync(link).isSymbolicLink()) old = readlinkSync(link);
  } catch {}
  // c'è già un cell che non è un link a un'altra copia di Cell: non si tocca
  if ((found && found !== link) || (existsSync(link) && !old?.endsWith("/bin/cell"))) return warn(`C'è già un altro comando cell (${found ?? link}): usa bun run dalla cartella di Cell.`);
  try {
    rmSync(link, { force: true });
    symlinkSync(bin, link);
  } catch (e) {
    return warn(`Non riesco a crearlo in ${dirname(link)}: ${(e as Error).message}`);
  }
  ok("Fatto: cell pair, cell update, cell doctor… da qualunque cartella");
}

async function hub() {
  head("Hub");
  await service({ quiet: true });
  ok("Acceso, e riparte da solo a ogni accesso al Mac");
}

async function firstDevice(httpsOn: boolean) {
  const httpsUrl = async () => (await ask<DevicesState>("/api/devices")).addresses.https;
  if (httpsOn && !(await httpsUrl())) {
    doing("Preparo l'indirizzo https: la prima volta può volerci un paio di minuti");
    const r = await waitFor(httpsUrl, { every: 2000, until: Date.now() + 200_000 });
    if (!("value" in r)) warn("L'https non è ancora pronto: per ora il QR porta all'indirizzo http, dove non si detta.");
  }
  const { devices } = await ask<DevicesState>("/api/devices");
  if (devices.length) {
    head("Dispositivi");
    return ok(`${devices.length === 1 ? "Un dispositivo già collegato" : `${devices.length} dispositivi già collegati`}. Per un altro: ${cmd("pair")}`);
  }
  head("Collega il telefono o l'iPad");
  hint("Sul dispositivo installa Tailscale ed entra con lo stesso account. Poi inquadra il QR con la fotocamera.");
  if (!interactive) return console.log(`  Quando sei pronto: ${cmd("pair")}`);
  if (!(await pair(true))) later.push(() => `Per collegare un dispositivo: ${cmd("pair")}`);
}

// ------------------------------------------------------------------ i comandi

export async function install(o: { update?: boolean } = {}) {
  if (process.platform !== "darwin") throw new Stop("Cell gira solo su Mac.");
  if (!process.env.CELL_BOOTSTRAP && !o.update) console.log(`\n${bold("Cell")}: installo quello che manca. Si può rilanciare quando vuoi.`);
  await ghostex();
  const httpsOn = await https(await tailscale());
  await ui();
  await voice();
  await talk();
  await extras();
  await command();
  await hub();
  if (!o.update) await firstDevice(httpsOn);
  if (later.length) {
    head("Da fare");
    for (const l of later) console.log(`  ${yellow("•")} ${l()}`);
  }
  console.log(`\n${green(bold("Fatto."))} ${dim(`Se qualcosa non va: ${cmd("doctor")}`)}\n`);
}

export async function update() {
  head("Versione nuova");
  const rev = async () => (await out(["git", "-C", ROOT, "rev-parse", "HEAD"]))?.trim() ?? "";
  const before = await rev();
  if (!(await run(["git", "-C", ROOT, "pull", "--ff-only"], { quiet: true }))) throw new Stop("git pull non è riuscito: guarda sopra.");
  const after = await rev();
  if (before === after) ok("Avevi già l'ultima");
  else {
    const log = ((await out(["git", "-C", ROOT, "log", "--format=%s", `${before}..${after}`])) ?? "").trim().split("\n").filter(Boolean);
    ok(log.length === 1 ? "Una novità" : `${log.length} novità`);
    for (const s of log.slice(0, 8)) hint(`• ${s}`);
    if (((await out(["git", "-C", ROOT, "diff", "--name-only", before, after])) ?? "").includes("shell/android/")) later.push(() => "È cambiata l'app Android: se la usi, ricompilala (README, «App Android»).");
  }
  for (const l of later) console.log(`  ${yellow("•")} ${l()}`);
  // il resto con il codice appena scaricato, non con quello già caricato qui
  const p = Bun.spawn([process.execPath, join(ROOT, "hub/cell.ts"), "install", "--update"], { stdio: ["inherit", "inherit", "inherit"] });
  process.exitCode = await p.exited;
}
