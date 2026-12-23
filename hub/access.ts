/**
 * Chi può entrare nell'hub. L'hub scrive agli agenti, apre terminali e legge i progetti: chi entra ha in mano il Mac.
 *
 * Quattro controlli, in quest'ordine, su ogni richiesta (pagine, API, stream, WebSocket e anteprime dei siti):
 *  1. la rete: solo dal Mac stesso (o col cavo, via `adb reverse`) e da Tailscale. La rete locale è chiusa, perché lì
 *     l'http viaggia in chiaro: si apre solo con HUB_LAN=1;
 *  2. l'origine: una pagina di un altro sito, o il sito mostrato in un'anteprima, non può dare comandi all'hub, nemmeno
 *     dal browser del Mac (Origin e Sec-Fetch-Site);
 *  3. la credenziale: ogni dispositivo ha la sua (256 bit a caso), in un cookie che la pagina non può leggere. Sul Mac
 *     resta solo l'impronta SHA-256, in ~/.config/cell-agent/devices.json;
 *  4. il legame: una credenziale nata da Tailscale vale solo da quell'indirizzo, che WireGuard garantisce. Copiata su
 *     un altro computer non apre niente.
 *
 * Un dispositivo si collega con un codice di 8 caratteri che vale 5 minuti e una volta sola: lo dà
 * `bun hub/cell.ts pair` sul Mac, oppure Impostazioni → Dispositivi da un dispositivo già collegato. Da lì si toglie
 * anche: i suoi stream e i suoi terminali si chiudono subito.
 *
 * Dal Mac senza credenziale passano solo i webhook (hub/push.ts), così gli script restano un `curl` di una riga.
 * I comandi di hub/cell.ts usano ~/.config/cell-agent/mac-key, che vale solo dal Mac.
 */

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BadRequest } from "./gx.ts";

export type Device = {
  id: string;
  name: string;
  /** SHA-256 della credenziale, in esadecimale: la credenziale vera ce l'ha solo il dispositivo */
  hash: string;
  createdAt: number;
  lastSeen: number;
  /** l'indirizzo Tailscale da cui è nata: vale solo da lì (null: nata dal Mac o dalla rete locale) */
  ip: string | null;
};

/** Esito del controllo: who è l'id del dispositivo, "mac" (chiave del Mac) o "webhook". */
export type Grant = { ok: true; who: string; device?: Device } | { ok: false; status: 401 | 403; error: string; why: string };

export const CODE_MS = 5 * 60_000;
const CODE_TRIES = 5;
const PAIR_PER_MINUTE = 10;
const UNUSED_MS = 90 * 86400_000; // un dispositivo che non si vede da 90 giorni si toglie da solo
const COOKIE_AGE = 400 * 86400; // il massimo che i browser accettano; si rinnova a ogni apertura
/** Senza 0/O, 1/I/L: il codice si legge da uno schermo e si scrive su un altro. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

// ------------------------------------------------------------------ parti pure

const plain = (ip: string | undefined) => (ip ?? "").replace(/^::ffff:/i, "");
export const isLoopback = (ip: string | undefined) => /^(127\.|::1$)/.test(plain(ip));
/** Gli indirizzi che Tailscale dà ai dispositivi: 100.64.0.0/10 e fd7a:115c:a1e0::/48. */
export const isTailscale = (ip: string | undefined) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^fd7a:115c:a1e0:/i.test(plain(ip));
/** La connessione è cifrata: dal Mac stesso (o col cavo) oppure dentro Tailscale. */
export const isEncrypted = (ip: string | undefined) => isLoopback(ip) || isTailscale(ip);

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));

/** Il codice come lo scrive una persona ("abcd 2345", "ABCD-2345") → "ABCD2345". */
export const cleanCode = (s: unknown) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

const cookies = (req: Request) =>
  (req.headers.get("cookie") ?? "").split(/;\s*/).flatMap((c) => {
    const i = c.indexOf("=");
    return i > 0 ? [[c.slice(0, i), c.slice(i + 1)] as const] : [];
  });

/**
 * I cookie dell'hub. In https il prefisso __Host- impedisce a un altro servizio sullo stesso nome (i cookie non
 * guardano la porta) di metterne uno suo al posto di questo.
 */
const HTTP_COOKIE = "cell";
const HTTPS_COOKIE = "__Host-cell";
export const isHubCookie = (name: string) => [HTTP_COOKIE, HTTPS_COOKIE].includes(name.trim());

export function setCookie(token: string, https: boolean, age = COOKIE_AGE): string {
  return `${https ? HTTPS_COOKIE : HTTP_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${https ? "; Secure" : ""}`;
}

/**
 * La richiesta viene da una pagina dell'hub, o non viene da un browser. Le letture semplici (immagini, script) non
 * mandano Origin ma Sec-Fetch-Site sì, dove il browser lo dà. Aprire la pagina da un link resta possibile.
 */
export function fromHere(req: Request, api: boolean): boolean {
  const origin = req.headers.get("origin");
  if (origin !== null) {
    try {
      if (new URL(origin).host !== (req.headers.get("host") ?? "")) return false;
    } catch {
      return false; // "null": un documento isolato
    }
  }
  const site = req.headers.get("sec-fetch-site");
  if (!site || site === "same-origin" || site === "none") return true;
  return !api && req.method === "GET" && req.headers.get("sec-fetch-mode") === "navigate";
}

/** Le sole cose dell'API che una pagina carica come immagine, audio, video o scheda nuova. */
const RESOURCES = /^\/api\/(projects\/[\w-]+\/raw|attachment|media\/art|deck\/icon)$/;

/**
 * Una richiesta all'API fatta dal codice di Cell, non da un pezzo di HTML. Se del testo scritto da altri riuscisse a
 * infilare un modulo o un'immagine nella pagina, partirebbero dalla nostra origine e con il nostro cookie: ma un
 * modulo non può dichiararsi JSON, e un'immagine dice di esserlo.
 */
export function fromCode(req: Request, path: string): boolean {
  const type = req.headers.get("content-type");
  if (req.method !== "GET" && type && !/^application\/json\b/i.test(type)) return path === "/api/client-log";
  const dest = req.headers.get("sec-fetch-dest");
  return !dest || dest === "empty" || dest === "websocket" || RESOURCES.test(path);
}

/** Gli script sul Mac (curl) possono mandare valori e avvisi senza credenziale; un browser no. */
function isWebhook(req: Request, url: URL) {
  if (req.method !== "POST" || !/^\/api\/(notify|push\/[^/]+|goto\/\w+)$/.test(url.pathname)) return false;
  if (req.headers.has("origin") || req.headers.has("sec-fetch-site")) return false;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.get("host") ?? "");
}

// ------------------------------------------------------------------ registro

type Code = { code: string; until: number; tries: number };
type Options = { dir: string; lan?: boolean; now?: () => number; onPair?: (d: Device) => void };

export class Access {
  private devices: Device[] = [];
  private code: Code | null = null;
  private attempts: number[] = [];
  private live = new Map<string, Set<() => void>>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private macKey: string;
  private now: () => number;
  readonly lan: boolean;

  constructor(private opts: Options) {
    this.now = opts.now ?? Date.now;
    this.lan = opts.lan ?? false;
    mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
    chmodSync(opts.dir, 0o700); // c'era già, con permessi più larghi
    this.macKey = this.readMacKey();
    this.readDevices();
  }

  private file = (name: string) => join(this.opts.dir, name);

  private readMacKey(): string {
    const file = this.file("mac-key");
    if (existsSync(file)) return readFileSync(file, "utf8").trim();
    const key = randomBytes(32).toString("base64url");
    writeFileSync(file, `${key}\n`, { mode: 0o600 });
    return key;
  }

  private readDevices() {
    const file = this.file("devices.json");
    if (existsSync(file)) {
      try {
        const list = JSON.parse(readFileSync(file, "utf8")) as Device[];
        this.devices = list.filter((d) => this.now() - d.lastSeen < UNUSED_MS);
      } catch (e) {
        // rovinato: si riparte senza dispositivi (da ricollegare)
        console.error(`devices.json illeggibile, i dispositivi vanno ricollegati: ${(e as Error).message}`);
        renameSync(file, `${file}.rotto`);
        this.save();
      }
      return;
    }
    this.save();
  }

  private save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const file = this.file("devices.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(this.devices, null, 1), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  // ---------------------------------------------------------------- controllo

  /** I primi due controlli, rete e origine, che valgono anche per chi non ha ancora una credenziale. */
  gate(req: Request, url: URL, ip: string | undefined, preview = false): Extract<Grant, { ok: false }> | null {
    if (!isLoopback(ip) && !isTailscale(ip) && !this.lan)
      return { ok: false, status: 403, error: "L'hub risponde solo via Tailscale o col cavo.", why: "rete locale chiusa" };
    const api = !preview && url.pathname.startsWith("/api/");
    if (!fromHere(req, api)) return { ok: false, status: 403, error: "Richiesta da un'altra pagina.", why: "origine estranea" };
    if (api && !isWebhook(req, url) && !fromCode(req, url.pathname)) return { ok: false, status: 403, error: "Richiesta non valida.", why: "non viene dal codice di Cell" };
    return null;
  }

  /**
   * Può entrare? `preview`: una richiesta a un sito in anteprima (hub/project.ts). Lì vale solo il cookie: un Bearer o
   * un `?token=` sono del sito.
   */
  check(req: Request, url: URL, ip: string | undefined, preview = false): Grant {
    const local = isLoopback(ip);
    const refused = this.gate(req, url, ip, preview);
    if (refused) return refused;

    const auth = req.headers.get("authorization");
    const bearer = !preview && auth?.startsWith("Bearer ") ? auth.slice(7) : null;
    if (bearer && local && same(bearer, this.macKey)) return { ok: true, who: "mac" };
    const given = [
      ...(bearer ? [bearer] : []),
      ...cookies(req)
        .filter(([name]) => isHubCookie(name))
        .map(([, value]) => value),
    ];
    let moved = false;
    for (const token of given) {
      const d = this.find(token);
      if (!d) continue;
      if (d.ip && !local && d.ip !== plain(ip)) {
        moved = true;
        continue;
      }
      return this.grant(d);
    }
    if (local && !preview && isWebhook(req, url)) return { ok: true, who: "webhook" };
    if (moved) return { ok: false, status: 401, error: "Questo dispositivo ha cambiato indirizzo: collegalo di nuovo.", why: "indirizzo diverso" };
    return { ok: false, status: 401, error: "Dispositivo non collegato.", why: given.length ? "credenziale non valida" : "senza credenziale" };
  }

  private find(token: string): Device | undefined {
    const hash = Buffer.from(sha(token));
    return this.devices.find((d) => timingSafeEqual(Buffer.from(d.hash), hash));
  }

  private grant(d: Device): Grant {
    if (this.now() - d.lastSeen >= UNUSED_MS) {
      this.revoke(d.id);
      return { ok: false, status: 401, error: "Dispositivo non usato da troppo tempo: collegalo di nuovo.", why: "scaduto" };
    }
    if (this.now() - d.lastSeen > 60_000) {
      d.lastSeen = this.now();
      this.saveTimer ??= setTimeout(() => this.save(), 5 * 60_000); // l'ultima volta non vale una scrittura al minuto
      (this.saveTimer as { unref?: () => void }).unref?.();
    }
    return { ok: true, who: d.id, device: d };
  }

  // ---------------------------------------------------------------- collegamento

  /** Un codice nuovo: quello di prima smette di valere. */
  newCode(): { code: string; until: number } {
    const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    this.code = { code, until: this.now() + CODE_MS, tries: 0 };
    return { code, until: this.code.until };
  }

  /** Codice giusto → un dispositivo nuovo e la sua credenziale, che non si rivedrà più. */
  pair(given: unknown, name: unknown, ip: string | undefined): { token: string; device: Device } {
    const t = this.now();
    this.attempts = this.attempts.filter((x) => t - x < 60_000);
    if (this.attempts.length >= PAIR_PER_MINUTE) throw new BadRequest("Troppi tentativi: aspetta un minuto.");
    this.attempts.push(t);
    const c = this.code;
    if (!c || t > c.until) throw new BadRequest("Il codice è scaduto. Fanne uno nuovo sul Mac.");
    if (!same(cleanCode(given), c.code)) {
      if (++c.tries >= CODE_TRIES) this.code = null;
      throw new BadRequest(this.code ? "Codice sbagliato." : "Codice sbagliato troppe volte. Fanne uno nuovo sul Mac.");
    }
    this.code = null;
    return this.add(name, ip);
  }

  private add(name: unknown, ip: string | undefined): { token: string; device: Device } {
    const token = randomBytes(32).toString("base64url");
    const t = this.now();
    const device: Device = {
      id: randomBytes(5).toString("hex"),
      name: cleanName(name),
      hash: sha(token),
      createdAt: t,
      lastSeen: t,
      ip: isTailscale(ip) ? plain(ip) : null,
    };
    this.devices.push(device);
    this.save();
    this.opts.onPair?.(device);
    return { token, device };
  }

  /** Un dispositivo che entra ancora col token di prima riceve la sua credenziale, senza rifare il collegamento. */
  promote(name: string, ip: string | undefined): string {
    return this.add(name, ip).token;
  }

  // ---------------------------------------------------------------- elenco e revoca

  list(me?: string) {
    return this.devices
      .map(({ hash: _, ...d }) => ({ ...d, me: d.id === me, online: !!this.live.get(d.id)?.size }))
      .sort((a, b) => Number(b.me) - Number(a.me) || b.lastSeen - a.lastSeen);
  }

  rename(id: unknown, name: unknown) {
    const d = this.devices.find((x) => x.id === id);
    if (!d) throw new BadRequest("dispositivo non trovato");
    d.name = cleanName(name);
    this.save();
  }

  /** Toglie un dispositivo e chiude subito quello che ha aperto. */
  revoke(id: unknown): Device {
    const d = this.devices.find((x) => x.id === id);
    if (!d) throw new BadRequest("dispositivo non trovato");
    this.devices = this.devices.filter((x) => x !== d);
    this.save();
    for (const close of [...(this.live.get(d.id) ?? [])]) close();
    this.live.delete(d.id);
    return d;
  }

  /** Stream e terminali aperti di un dispositivo: `close` si chiama se viene tolto. Restituisce come smettere. */
  track(who: string, close: () => void): () => void {
    const set = this.live.get(who) ?? new Set();
    this.live.set(who, set.add(close));
    return () => void set.delete(close);
  }

  /** Lo stream SSE di una risposta, che si chiude se il dispositivo viene tolto. */
  watch(res: Response, who: string): Response {
    if (!res.body || !res.headers.get("content-type")?.startsWith("text/event-stream")) return res;
    const reader = res.body.getReader();
    let off = () => {};
    const body = new ReadableStream<Uint8Array>({
      start: (ctrl) => {
        off = this.track(who, () => {
          void reader.cancel().catch(() => {});
          try {
            ctrl.close();
          } catch {
            /* già chiuso */
          }
        });
      },
      async pull(ctrl) {
        const { done, value } = await reader.read();
        if (!done) return ctrl.enqueue(value);
        off();
        try {
          ctrl.close();
        } catch {
          /* tolto nel frattempo */
        }
      },
      cancel: (why) => (off(), reader.cancel(why)),
    });
    return new Response(body, { status: res.status, headers: res.headers });
  }
}

function cleanName(v: unknown): string {
  return (
    String(v ?? "")
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40) || "Dispositivo"
  );
}
