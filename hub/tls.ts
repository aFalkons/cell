/**
 * HTTPS per l'iPad: Safari dà il microfono (getUserMedia) solo in un contesto sicuro, quindi accanto al listener
 * http (:8787, il telefono) l'hub apre un listener https (:8443, HUB_TLS_PORT) col certificato vero di Tailscale per
 * il nome MagicDNS del Mac (`tailscale status --json` → Self.DNSName, tra i CertDomains).
 *
 * Niente `tailscale serve`: un proxy arriverebbe all'hub da 127.0.0.1, e hub/access.ts non saprebbe da quale
 * dispositivo viene la richiesta. Qui è Bun.serve a fare TLS, con lo stesso fetch/websocket del listener http, e vede
 * l'IP vero del client.
 *
 * Il certificato lo dà `tailscale cert` (Let's Encrypt via tailscaled, ~90 giorni) e sta in ~/.config/cell-agent/tls/
 * (cartella 0700, chiave 0600). Se nel pannello di Tailscale "HTTPS Certificates" è spento (CertDomains null) l'hub
 * parte lo stesso, lo dice una volta nel log e riprova ogni 10 minuti; appena c'è, apre il listener senza riavvio.
 * Una volta su, ogni giorno rilancia `tailscale cert` (tailscaled rinnova solo quando serve) e se il certificato è
 * cambiato riapre il listener: Bun.serve non ricarica il TLS con reload(), quindi stop + nuovo serve (le connessioni
 * già aperte, stream e terminali, finiscono col certificato vecchio).
 *
 * Nel log mai il certificato o la chiave.
 */

import { X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "./paths.ts";

export const TLS_DIR = join(CONFIG, "tls");
const APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
export const RETRY_MS = 10 * 60_000;
export const RENEW_MS = 24 * 3600_000;
const CERT_TIMEOUT = 180_000; // il primo certificato passa da una sfida DNS di Let's Encrypt: può volerci un po'
export const HTTPS_OFF = "https: certificati Tailscale non attivi (https://login.tailscale.com/admin/dns → Enable HTTPS)";

export type TsStatus = { BackendState?: string; CertDomains?: string[] | null; Self?: { DNSName?: string } };
/** Cosa fare: chiedere il certificato per `domain`, oppure aspettare (con la riga per il log). */
export type Plan = { domain: string } | { wait: string };
export type Pair = { cert: string; key: string };
/** Quello che serve di un Bun.Server: fermarlo quando cambia il certificato. */
export type Listener = { stop(closeActiveConnections?: boolean): unknown };

// ------------------------------------------------------------------ parti pure

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
/** "Mac.tail1.ts.net." → "mac.tail1.ts.net" (MagicDNS chiude i nomi col punto). */
const bare = (d: unknown) => (typeof d === "string" ? d.trim().replace(/\.$/, "").toLowerCase() : "");

/** L'output di `tailscale status --json` (null se non è JSON). */
export function parseStatus(text: string): TsStatus | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    const j = JSON.parse(text.slice(start));
    return j && typeof j === "object" && !Array.isArray(j) ? (j as TsStatus) : null;
  } catch {
    return null;
  }
}

/** Il dominio per cui chiedere il certificato: quello del Mac (Self.DNSName) se è tra i CertDomains, se no il primo. */
export function planCert(st: TsStatus | null): Plan {
  if (!st) return { wait: "https: non riesco a leggere lo stato di Tailscale" };
  if (st.BackendState && st.BackendState !== "Running") return { wait: `https: Tailscale non è connesso (${st.BackendState})` };
  const domains = (Array.isArray(st.CertDomains) ? st.CertDomains : []).map(bare).filter((d) => DOMAIN.test(d));
  if (!domains.length) return { wait: HTTPS_OFF };
  const self = bare(st.Self?.DNSName);
  return { domain: domains.includes(self) ? self : domains[0] };
}

/** Certificato (con la catena) e chiave da un output PEM, come quello di `tailscale cert --cert-file - --key-file -`. */
export function splitPem(out: string): Pair | null {
  const blocks = out.match(/-----BEGIN ([A-Z0-9 ]+)-----[\s\S]*?-----END \1-----/g) ?? [];
  const certs = blocks.filter((b) => b.startsWith("-----BEGIN CERTIFICATE-----"));
  const key = blocks.find((b) => /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(b));
  return certs.length && key ? { cert: `${certs.join("\n")}\n`, key: `${key}\n` } : null;
}

/** L'ultima riga utile di un errore della CLI, senza data e senza nulla che somigli a un PEM. */
export function cleanError(text: string): string {
  const lines = text
    .replace(/-----BEGIN [\s\S]*?-----END [A-Z0-9 ]+-----/g, "")
    .replace(/-----BEGIN [\s\S]*$/, "")
    .split("\n")
    .map((l) => l.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d(\.\d+)? /, "").trim())
    .filter(Boolean);
  return (lines.at(-1) ?? "").slice(0, 200) || "errore sconosciuto";
}

/** L'errore di `tailscale cert` quando "HTTPS Certificates" è spento nel pannello. */
export const certsOff = (msg: string) => /does not support getting TLS certs|HTTPS (is )?(not enabled|disabled)|enable HTTPS/i.test(msg);

/** La riga del log col link per l'iPad. */
export const httpsLine = (domain: string, port: number, until?: Date) =>
  `  https:     https://${domain}:${port}/  (certificato Tailscale${until ? ` fino al ${until.toLocaleDateString("it-IT")}` : ""})`;

/** Scadenza del primo certificato della catena (null se non si legge). */
export function validTo(cert: string): Date | null {
  try {
    const d = new Date(new X509Certificate(cert).validTo);
    return Number.isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ tailscale

/** La CLI: HUB_TAILSCALE, quella nel PATH, Homebrew, o quella dentro l'app (variante standalone o App Store). */
export function tailscaleCli(): string | null {
  const forced = process.env.HUB_TAILSCALE;
  if (forced) return existsSync(forced) ? forced : null;
  return [Bun.which("tailscale"), "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", APP_CLI].find((p) => !!p && existsSync(p)) ?? null;
}

async function exec(cmd: string[], timeoutMs: number, cwd?: string) {
  // TAILSCALE_BE_CLI: senza terminale (launchd) il binario dell'app proverebbe ad aprire la sua interfaccia
  const p = Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, TAILSCALE_BE_CLI: "1" } });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { out, err: p.signalCode ? `tempo scaduto (${Math.round(timeoutMs / 1000)} s)` : err, ok: code === 0 };
}

const files = (domain: string) => ({ crt: join(TLS_DIR, `${domain}.crt`), key: join(TLS_DIR, `${domain}.key`) });

function ensureDir() {
  mkdirSync(TLS_DIR, { recursive: true, mode: 0o700 });
  chmodSync(TLS_DIR, 0o700);
}

/**
 * Chiede il certificato a tailscaled. Prima con --cert-file/--key-file in TLS_DIR; se la CLI non può scrivere lì
 * (la variante App Store gira in sandbox e scrive nel suo container: lo dice con un avviso "sandbox"), si fa dare
 * i PEM su stdout e i file li scrive l'hub. Lo stdout non finisce mai nel log.
 */
async function obtain(cli: string, domain: string): Promise<Pair> {
  ensureDir();
  const f = files(domain);
  const a = await exec([cli, "cert", "--cert-file", f.crt, "--key-file", f.key, domain], CERT_TIMEOUT, TLS_DIR);
  if (a.ok && !/sandbox/i.test(a.out + a.err) && existsSync(f.crt) && existsSync(f.key)) {
    chmodSync(f.key, 0o600);
    return { cert: readFileSync(f.crt, "utf8"), key: readFileSync(f.key, "utf8") };
  }
  const why = a.ok ? "i file non sono arrivati in ~/.config/cell-agent/tls" : cleanError(a.err);
  if (certsOff(why)) throw new Error(HTTPS_OFF);
  const b = await exec([cli, "cert", "--cert-file", "-", "--key-file", "-", domain], CERT_TIMEOUT, TLS_DIR);
  const pair = b.ok ? splitPem(b.out) : null;
  if (!pair) throw new Error(`https: tailscale cert ${domain} non riuscito: ${why} / ${b.ok ? "niente PEM su stdout" : cleanError(b.err)}`);
  writeFileSync(f.crt, pair.cert, { mode: 0o644 });
  writeFileSync(f.key, pair.key, { mode: 0o600 });
  chmodSync(f.key, 0o600);
  return pair;
}

/** Il certificato già su disco, se non scade entro un'ora (per partire anche quando tailscale cert non risponde). */
function saved(domain: string): Pair | null {
  const f = files(domain);
  try {
    const pair = { cert: readFileSync(f.crt, "utf8"), key: readFileSync(f.key, "utf8") };
    const until = validTo(pair.cert);
    return until && until.getTime() > Date.now() + 3600_000 ? pair : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ listener

export type HttpsOptions = {
  port: number;
  /** Apre il listener https con questo certificato (in server.ts: la stessa configurazione del listener http). */
  listen: (tls: Pair, domain: string) => Listener;
  log?: (line: string) => void;
};

/** Avvia il giro: subito, poi ogni 10 minuti finché il certificato non c'è e ogni giorno dopo. */
export function startHttps(opts: HttpsOptions) {
  const log = opts.log ?? ((l: string) => console.log(l));
  let server: Listener | null = null;
  let active: string | null = null; // il certificato in uso, per capire se il rinnovo l'ha cambiato
  let said = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | null = null;
  let stopped = false;

  // La stessa riga ogni 10 minuti riempirebbe il log: si ripete solo quando cambia
  const say = (line: string) => {
    if (line !== said) log(line);
    said = line;
  };

  async function check(): Promise<number> {
    const cli = tailscaleCli();
    if (!cli) {
      say("https: CLI di Tailscale non trovata (né nel PATH né in /Applications/Tailscale.app); riprovo ogni 10 minuti");
      return RETRY_MS;
    }
    const plan = planCert(parseStatus((await exec([cli, "status", "--json"], 15_000)).out));
    if ("wait" in plan) {
      say(`${plan.wait}; ${server ? "resta aperto col certificato di prima" : "riprovo ogni 10 minuti"}`);
      return RETRY_MS;
    }
    let pair: Pair;
    let next = RENEW_MS;
    try {
      pair = await obtain(cli, plan.domain);
    } catch (e) {
      const msg = (e as Error).message;
      const old = server ? null : saved(plan.domain);
      if (!old) {
        say(`${msg}; ${server ? "resta aperto col certificato di prima, " : ""}riprovo fra 10 minuti`);
        return RETRY_MS;
      }
      say(`${msg}; parto col certificato salvato e riprovo fra 10 minuti`);
      pair = old;
      next = RETRY_MS;
    }
    if (stopped || (server && pair.cert === active)) return next;
    const renewed = !!server;
    if (server) server.stop();
    server = null;
    try {
      server = opts.listen(pair, plan.domain);
    } catch (e) {
      say(`https: non riesco ad aprire :${opts.port} (${cleanError((e as Error).message)}); riprovo fra 10 minuti`);
      return RETRY_MS;
    }
    active = pair.cert;
    said = "";
    if (renewed) log("https: certificato rinnovato, listener riaperto");
    log(httpsLine(plan.domain, opts.port, validTo(pair.cert) ?? undefined));
    return next;
  }

  async function loop() {
    let next = RETRY_MS;
    try {
      next = await check();
    } catch (e) {
      say(`https: ${cleanError((e as Error)?.message ?? String(e))}; riprovo fra 10 minuti`);
    }
    if (!stopped) timer = setTimeout(() => void refresh(), next);
  }

  /** Ricontrolla subito (senza sovrapporsi a un controllo in corso). */
  function refresh(): Promise<void> {
    clearTimeout(timer);
    running ??= loop().finally(() => (running = null));
    return running;
  }

  void refresh();
  return {
    refresh,
    stop() {
      stopped = true;
      clearTimeout(timer);
      server?.stop(true);
      server = null;
    },
  };
}
