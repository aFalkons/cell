/**
 * Progetto e Mac: file del progetto, modifiche Git, porte aperte e anteprima web
 *. Tutto in sola lettura, come nell'app ufficiale.
 *
 * I file passano da gxserver (runProjectDocsAction): è lui a tenere i percorsi dentro il progetto
 * (rifiuta "..", percorsi assoluti e file nascosti). Attenzione: quando rifiuta risponde ok:true con un
 * campo `error`, che qui diventa un errore vero.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { isHubCookie } from "./access.ts";
import { GIT } from "./git.ts";
import { readSome } from "./gx.ts";
import { BadRequest, cliJson, gx } from "./gx.ts";
import { inventory } from "./inventory.ts";

const TEXT_MAX = 2_000_000;
const RAW_MAX = 12 * 1024 * 1024;

export type DocsEntry = { path: string; name: string; kind: "file" | "directory"; depth: number; modifiedAt: string | null; size: number | null };

async function docs<T extends Record<string, unknown>>(projectId: string, action: string, fields: Record<string, unknown> = {}): Promise<T> {
  const r = await gx<T & { error?: string }>(
    "runProjectDocsAction",
    { projectId, scope: "project", action, requestId: `cell-${action}-${Date.now()}`, ...fields },
    60_000,
  );
  if (r?.error) throw new BadRequest(r.error);
  return r;
}

const trimEntry = (e: DocsEntry): DocsEntry => ({ path: e.path, name: e.name, kind: e.kind, depth: e.depth, modifiedAt: e.modifiedAt, size: e.size });

export async function listFiles(projectId: string, path: string) {
  const r = await docs<{ entries?: DocsEntry[] }>(projectId, "list", { path });
  const entries = (r.entries ?? []).map(trimEntry);
  // cartelle prima, poi per nome
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, "it") : a.kind === "directory" ? -1 : 1));
  return { path, entries };
}

export async function searchFiles(projectId: string, query: string) {
  const r = await docs<{ entries?: DocsEntry[]; truncated?: boolean }>(projectId, "search", { query, extensions: [] });
  return { entries: (r.entries ?? []).map(trimEntry), truncated: !!r.truncated };
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  pdf: "application/pdf",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};
const extOf = (p: string) => p.split(".").pop()?.toLowerCase() ?? "";
export const mimeOf = (p: string) => MIME[extOf(p)] ?? "application/octet-stream";

export type FileView = {
  path: string;
  name: string;
  size: number | null;
  modifiedAt: string | null;
  /** markdown e html si disegnano, text come sorgente numerato, image/video/audio dal file grezzo */
  kind: "markdown" | "html" | "text" | "image" | "video" | "audio" | "binary" | "large";
  text?: string;
};

export async function readFile(projectId: string, path: string): Promise<FileView> {
  const st = await docs<{ file?: { kind?: string; size?: number; name?: string; modifiedAt?: string; missing?: boolean } }>(projectId, "stat", { path });
  const f = st.file;
  if (!f || f.missing) throw new BadRequest("file non trovato");
  const base = { path, name: f.name ?? path.split("/").pop() ?? path, size: f.size ?? null, modifiedAt: f.modifiedAt ?? null };
  const mime = mimeOf(path);
  if (mime.startsWith("image/")) return { ...base, kind: "image" };
  if (mime.startsWith("video/")) return { ...base, kind: "video" };
  if (mime.startsWith("audio/")) return { ...base, kind: "audio" };
  if (f.kind !== "text") return { ...base, kind: "binary" };
  if ((f.size ?? 0) > TEXT_MAX) return { ...base, kind: "large" };
  const { dataBase64 } = await docs<{ dataBase64?: string }>(projectId, "readResource", { path });
  const text = Buffer.from(dataBase64 ?? "", "base64").toString("utf8");
  const ext = extOf(path);
  return { ...base, kind: ext === "md" || ext === "markdown" ? "markdown" : ext === "html" || ext === "htm" ? "html" : "text", text };
}

/** I byte del file (immagini, video, PDF) per l'anteprima, fino a 12 MB. */
export async function rawFile(projectId: string, path: string): Promise<Response> {
  const st = await docs<{ file?: { size?: number; missing?: boolean } }>(projectId, "stat", { path });
  if (!st.file || st.file.missing) throw new BadRequest("file non trovato");
  if ((st.file.size ?? 0) > RAW_MAX) throw new BadRequest("file troppo grande per l'anteprima (oltre 12 MB)");
  const { dataBase64 } = await docs<{ dataBase64?: string }>(projectId, "readResource", { path });
  return new Response(Buffer.from(dataBase64 ?? "", "base64"), { headers: { "content-type": mimeOf(path), "cache-control": "private, max-age=60" } });
}

export async function gitChanges(projectId: string, scope: string) {
  if (scope !== "main" && scope !== "uncommitted") throw new BadRequest("ambito non valido");
  const r = await gx<{
    isRepo?: boolean;
    patch?: string;
    baseLabel?: string;
    branch?: string | null;
    defaultBranch?: string | null;
    onDefaultBranch?: boolean;
    truncated?: boolean;
    tooLargePaths?: string[];
    untrackedPaths?: string[];
    error?: string;
  }>("runGitAction", { projectId, action: "changesDiff", scope, ignoreWhitespace: false }, 60_000);
  if (r?.error) throw new BadRequest(r.error);
  return {
    isRepo: r.isRepo !== false,
    patch: r.patch ?? "",
    baseLabel: r.baseLabel ?? "HEAD",
    branch: r.branch ?? null,
    onDefaultBranch: !!r.onDefaultBranch,
    truncated: !!r.truncated,
    tooLargePaths: r.tooLargePaths ?? [],
    untrackedPaths: r.untrackedPaths ?? [],
  };
}

// ------------------------------------------------------------------ porte e anteprima web

/** Servizi di sistema che non sono siti da guardare. */
const SYSTEM = /^(ControlCe|ControlCenter|ARDAgent|rapportd|adb|sharingd|AirPlayXP|identitys|figma_age|Spotify|Dropbox|com\.docke|mDNSRespo|gxserver|Ghostex|stable|Raycast|\d+\.\d+)/i;
// (i processi di Claude Code si chiamano col numero di versione, es. "2.1.330")

/** La cartella di lavoro di ogni processo (una sola chiamata a lsof): dice a quale progetto appartiene il server. */
async function folders(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length) return out;
  // lsof esce con errore se anche un solo processo è sparito: l'uscita si legge comunque
  const proc = Bun.spawn(["/usr/sbin/lsof", "-a", "-d", "cwd", "-Fpn", "-p", pids.join(",")], { stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => proc.kill(), 10_000);
  const text = await new Response(proc.stdout).text();
  clearTimeout(timer);
  let pid = 0;
  for (const line of String(text).split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n" && pid) out.set(pid, line.slice(1));
  }
  return out;
}

/** "10-18:05:39", "01:19:08" o "06:03" (ps etime) in secondi. */
export function etimeSeconds(t: string): number | null {
  const m = t.trim().match(/^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/);
  return m ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]) : null;
}
/** Da quando gira ogni processo: i server dimenticati accesi da giorni si riconoscono subito. */
async function startedAt(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length) return out;
  const proc = Bun.spawn(["/bin/ps", "-o", "pid=,etime=", "-p", pids.join(",")], { stdout: "pipe", stderr: "ignore" });
  for (const line of (await new Response(proc.stdout).text()).split("\n")) {
    const [pid, etime = ""] = line.trim().split(/\s+/);
    const s = etimeSeconds(etime);
    if (pid && s != null) out.set(Number(pid), new Date(Date.now() - s * 1000).toISOString());
  }
  return out;
}

const FRIENDLY: [RegExp, string][] = [
  [/^next-server/i, "Next.js"],
  [/^node$/i, "Node"],
  [/^python/i, "Python"],
  [/^bun/i, "Bun"],
  [/^ruby/i, "Ruby"],
  [/^java$/i, "Java"],
];

/** La cartella della pagina di Cell: il suo server di sviluppo non è un sito da guardare da dentro Cell. */
const OWN_PAGE = join(import.meta.dir, "../shell/web");
const ownPorts = new Set<number>();

export async function listPorts() {
  const r = await cliJson<{ ports?: { address: string; command: string; pid: number; port: number }[] }>(["ports", "--json"]);
  const seen = new Set<number>();
  // Via i servizi di sistema e l'hub stesso (la sua porta e i proxy delle anteprime)
  const ports = (r.ports ?? [])
    .filter((p) => p.pid !== process.pid && !SYSTEM.test(p.command) && !seen.has(p.port) && seen.add(p.port))
    .sort((a, b) => a.port - b.port);
  const pids = [...new Set(ports.map((p) => p.pid))];
  const [cwd, started] = await Promise.all([folders(pids), startedAt(pids)]);
  // Il nome del progetto Ghostex che contiene la cartella (il più specifico), altrimenti il nome della cartella.
  // Non la cartella personale, che da Ghostex 13 è un progetto anche lei: conterrebbe i programmi di chiunque
  const projects = [...((await inventory().catch(() => null))?.projects ?? [])].filter((p) => p.path && !p.builtIn).sort((a, b) => b.path.length - a.path.length);
  ownPorts.clear();
  for (const p of ports) if (cwd.get(p.pid) === OWN_PAGE) ownPorts.add(p.port);
  const owner = (dir: string) => projects.find((p) => dir === p.path || dir.startsWith(p.path + "/"));
  const label = (dir: string) => owner(dir)?.name ?? dir.split("/").filter(Boolean).pop() ?? null;
  return Promise.all(
    ports
      // le app del Mac (Raycast e simili) girano da "/": i server di sviluppo partono dalla cartella di un progetto
      .filter((p) => cwd.get(p.pid) !== "/" && !ownPorts.has(p.port))
      .map(async (p) => {
        const dir = cwd.get(p.pid);
        const mine = dir ? owner(dir) : undefined;
        const projectId = mine?.id ?? null;
        // solo i server dei progetti: alle app degli altri non si chiede niente
        const page = projectId ? await probe(p.port, p.pid) : { web: false, title: null };
        return {
          port: p.port,
          command: FRIENDLY.find(([re]) => re.test(p.command))?.[1] ?? p.command,
          folder: dir ? label(dir) : null,
          projectId,
          /** la cartella dentro il progetto da cui è partito ("apps/trainer-web"; "" se è la radice) */
          app: dir && mine ? dir.slice(mine.path.length).replace(/^\//, "") : null,
          since: started.get(p.pid) ?? null,
          local: ["127.0.0.1", "::1", "[::1]"].includes(p.address),
          ...page,
        };
      }),
  );
}

/**
 * Dove risponde una porta del Mac: 127.0.0.1 o, per chi ascolta solo su IPv6 (Vite e simili, che con Node recente
 * stanno su ::1), [::1].
 */
async function loopback(port: number): Promise<string> {
  for (const host of ["127.0.0.1", "::1"]) {
    const ok = await new Promise<boolean>((done) => {
      const s = connect({ host, port, timeout: 1000 });
      const end = (v: boolean) => {
        s.destroy();
        done(v);
      };
      s.once("connect", () => end(true));
      s.once("error", () => end(false));
      s.once("timeout", () => end(false));
    });
    if (ok) return host === "::1" ? "[::1]" : host;
  }
  return "127.0.0.1";
}

type Page = { web: boolean; title: string | null };
const probes = new Map<string, { at: number; value: Promise<Page> }>(); // "porta:pid" → cosa risponde
const PAGE_TTL = 5 * 60_000;
const NO_PAGE_TTL = 60_000;

/** Un rimando resta su questo server? Se porta a un'altra macchina (un agente che rimanda al suo sito), qui non c'è niente da vedere. */
function staysHere(location: string | null, port: number): boolean {
  if (!location) return false;
  const to = new URL(location, `http://localhost:${port}/`);
  return ["localhost", "127.0.0.1", "[::1]"].includes(to.hostname) && to.port === String(port);
}

/**
 * La porta serve una pagina web? Un GET di "/" con una risposta HTML (o un rimando a una sua pagina) vuol dire sì, e
 * dalla pagina si prende il titolo. API, debugger e porte interne (Wrangler ne apre parecchie) rispondono altro o niente. In cache
 * 5 minuti (1 se non è una pagina o non ha un titolo: potrebbe essere ancora in avvio).
 */
export function probe(port: number, pid: number): Promise<Page> {
  const key = `${port}:${pid}`;
  const old = probes.get(key);
  if (old && Date.now() - old.at < PAGE_TTL) return old.value;
  const value = (async (): Promise<Page> => {
    const none = { web: false, title: null };
    try {
      const base = `http://${await loopback(port)}:${port}`;
      const get = (path: string) => fetch(base + path, { headers: { accept: "text/html", "accept-encoding": "identity" }, redirect: "manual", signal: AbortSignal.timeout(1500) });
      let r = await get("/");
      // "/" che rimanda a /login è un sito: il titolo sta sulla pagina dove si arriva
      let moved = false;
      for (let hop = 0; hop < 3 && r.status >= 300 && r.status < 400; hop++) {
        const to = r.headers.get("location");
        await r.body?.cancel();
        if (!staysHere(to, port)) return none;
        moved = true;
        const u = new URL(to!, `http://localhost:${port}/`);
        const next = await get(u.pathname + u.search).catch(() => null);
        if (!next) return { web: true, title: null }; // la pagina è lenta a compilarsi: il sito c'è lo stesso
        r = next;
      }
      const html = (r.headers.get("content-type") ?? "").includes("text/html");
      if (!moved && !(r.ok && html)) {
        await r.body?.cancel();
        return none;
      }
      const title = html ? (await readSome(r, 64_000)).match(/<title[^>]*>([^<]*)/i)?.[1] : undefined;
      return { web: true, title: title?.replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim().slice(0, 80) || null };
    } catch {
      return none;
    }
  })();
  probes.set(key, { at: Date.now(), value });
  void value.then((v) => {
    const e = probes.get(key);
    if (!(v.web && v.title) && e?.value === value) e.at = Date.now() - PAGE_TTL + NO_PAGE_TTL;
  });
  if (probes.size > 200) probes.delete(probes.keys().next().value!);
  return value;
}

type PreviewServer = ReturnType<typeof Bun.serve>;
/** sockets: i WebSocket aperti; finché ce n'è uno il sito è in uso e il proxy resta */
type Proxy = { plain: PreviewServer; secure: PreviewServer | null; cert: string | null; usedAt: number; sockets: number };
/** Un WebSocket del sito: `up` è quello verso il server, `early` ciò che ha detto prima che il browser fosse collegato */
type Wire = { up: WebSocket; early: (string | ArrayBuffer)[] };
/** I codici che close() accetta: gli altri (1005, 1006…) li mette solo il browser */
const closeCode = (code: number) => (code === 1000 || (code >= 3000 && code < 5000) ? code : 1000);
const proxies = new Map<number, Proxy>(); // porta del Mac → il suo proxy

/**
 * Il certificato dell'https dell'hub (tls.ts). Da una pagina https (l'iPad, :8443) Safari non apre un iframe http:
 * ogni anteprima ha anche un listener https con lo stesso certificato, e il client sceglie quello giusto.
 */
let previewTls: { cert: string; key: string } | null = null;
export function setPreviewTls(pair: { cert: string; key: string } | null) {
  previewTls = pair;
}

/**
 * Le porte date alle anteprime, anche dopo un riavvio dell'hub: sono scritte su disco e si riaprono uguali. Senza, un
 * sito aperto sull'iPad puntava a una porta sparita e diceva "Mac non raggiungibile" finché non lo si riapriva.
 */
type Kept = { plain: number; tls: number | null };
let kept: Record<string, Kept> = {};
type Keep = { file: string; port: number; tlsPort: number; authorized: Authorized };
let keep: Keep | null = null;
function saveKept() {
  if (!keep) return;
  try {
    writeFileSync(keep.file, JSON.stringify(kept));
  } catch (e) {
    console.error(`porte delle anteprime non salvate: ${(e as Error).message}`);
  }
}
export async function keepPreviews(k: Keep) {
  keep = k;
  try {
    kept = JSON.parse(readFileSync(k.file, "utf8")) as Record<string, Kept>;
  } catch {
    kept = {}; // la prima volta il file non c'è
  }
  await listPorts().catch(() => []); // riconosce il server di sviluppo di Cell (ownPorts)
  await reopenPreviews();
}
/** Riapre le anteprime di prima sulle loro porte (all'avvio, e di nuovo quando arriva il certificato). */
export async function reopenPreviews() {
  const k = keep;
  if (k) await Promise.all(Object.keys(kept).map((port) => openPreview(Number(port), k.authorized).catch(() => null)));
}

const IDLE_MS = 30 * 60_000;
setInterval(() => {
  for (const [target, p] of proxies)
    if (!p.sockets && Date.now() - p.usedAt > IDLE_MS) {
      p.plain.stop(true);
      p.secure?.stop(true);
      proxies.delete(target);
      delete kept[target];
      saveKept();
    }
}, 5 * 60_000).unref();

/**
 * Anteprima di una porta del Mac: un piccolo proxy in ascolto sulla rete (porta casuale) che inoltra a
 * 127.0.0.1:<porta>. Così funzionano anche i server che ascoltano solo su localhost, e i percorsi
 * assoluti del sito (/_next/…) restano giusti perché il sito sta alla radice. Stesso accesso dell'hub
 * (il cookie vale per tutte le porte dello stesso host: hub/access.ts). tlsPort: la stessa anteprima in https, se l'hub ha il
 * certificato (setPreviewTls). Passano anche i WebSocket: l'aggiornamento dal vivo di Vite e Next, i giochi.
 */
type Authorized = (req: Request, url: URL, ip: string | undefined) => boolean;
export async function openPreview(
  port: number,
  authorized: Authorized,
): Promise<{ proxyPort: number; tlsPort: number | null }> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequest("porta non valida");
  let host = await loopback(port);
  const siteHost = () => (host === "127.0.0.1" ? `127.0.0.1:${port}` : `localhost:${port}`);
  const serve = (at: number, tls?: { cert: string; key: string }) => Bun.serve<Wire>({
    hostname: "0.0.0.0",
    port: at,
    idleTimeout: 0,
    tls,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (!authorized(req, url, srv.requestIP(req)?.address)) return new Response("Dispositivo non collegato a Cell.", { status: 401 });
      const entry = proxies.get(port);
      if (entry) entry.usedAt = Date.now();
      const headers = new Headers(req.headers);
      headers.set("host", siteHost());
      // Per il sito la sua pagina sta su localhost: senza, i server di sviluppo rifiutano le richieste "da un altro sito"
      const origin = req.headers.get("origin");
      const own = origin === `${tls ? "https" : "http"}://${req.headers.get("host")}`;
      if (own) headers.set("origin", `http://${siteHost()}`);
      // La credenziale dell'hub non va al sito; i cookie del sito sì (login ecc.)
      const cookies = (req.headers.get("cookie") ?? "").split(/;\s*/).filter((c) => c && !isHubCookie(c.split("=")[0]));
      if (cookies.length) headers.set("cookie", cookies.join("; "));
      else headers.delete("cookie");
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        // solo dalle pagine del sito: un'altra pagina aperta nel browser non deve potersi collegare
        if (origin && !own) return new Response("origine non ammessa", { status: 403 });
        return bridge(req, srv, `ws://${host}:${port}${url.pathname}${url.search}`, headers);
      }
      const plain = req.method === "GET" || req.method === "HEAD";
      // una copia di Cell dentro Cell confonde (sembra quella vera, ma è quella in lavorazione): si torna a quella vera
      if (plain && keep && ownPorts.has(port) && url.pathname === "/" && req.headers.get("accept")?.includes("text/html"))
        return Response.redirect(`${tls ? "https" : "http"}://${url.hostname}:${tls ? keep.tlsPort : keep.port}/`, 302);
      const ask = () => fetch(`http://${host}:${port}${url.pathname}${url.search}`, { method: req.method, headers, body: plain ? undefined : req.body, redirect: "manual" });
      try {
        let r: Response;
        try {
          r = await ask();
        } catch (e) {
          // il server è ripartito altrove (IPv4 ↔ IPv6): si ricerca dove risponde e si riprova una volta
          const now = await loopback(port);
          if (!plain || now === host) throw e;
          host = now;
          headers.set("host", siteHost());
          r = await ask();
        }
        const out = new Headers(r.headers);
        // fetch ha già decompresso il corpo: il browser non deve farlo di nuovo
        out.delete("content-encoding");
        out.delete("content-length");
        // i cookie non guardano la porta: il sito non può mettere il suo al posto di quello dell'hub
        const set = out.getSetCookie();
        if (set.some((c) => isHubCookie(c.split("=")[0]))) {
          out.delete("set-cookie");
          for (const c of set) if (!isHubCookie(c.split("=")[0])) out.append("set-cookie", c);
        }
        // anche queste valgono per tutto il Mac e non per la porta: l'una scollegherebbe Cell, l'altra ne chiuderebbe l'http
        for (const name of ["clear-site-data", "strict-transport-security"]) out.delete(name);
        // L'anteprima mostra il sito dentro l'app (iframe): via solo i divieti di incorniciatura, il resto della CSP resta
        out.delete("x-frame-options");
        const csp = out.get("content-security-policy");
        if (csp) out.set("content-security-policy", csp.split(";").filter((d) => !/^\s*frame-ancestors\b/i.test(d)).join(";"));
        return new Response(r.body, { status: r.status, statusText: r.statusText, headers: out });
      } catch {
        return new Response(`Niente in ascolto su 127.0.0.1:${port}`, { status: 502 });
      }
    },
    websocket: {
      open(ws) {
        const { up, early } = ws.data;
        const entry = proxies.get(port);
        if (entry) entry.sockets++;
        for (const m of early) ws.send(m);
        early.length = 0;
        up.onmessage = (e) => void ws.send(e.data);
        up.onclose = (e) => ws.close(closeCode(e.code), e.reason);
        if (up.readyState !== WebSocket.OPEN) ws.close();
      },
      message(ws, m) {
        if (ws.data.up.readyState === WebSocket.OPEN) ws.data.up.send(m);
      },
      close(ws, code, reason) {
        const entry = proxies.get(port);
        if (entry) {
          entry.sockets = Math.max(0, entry.sockets - 1);
          entry.usedAt = Date.now();
        }
        ws.data.up.onclose = null;
        ws.data.up.close(closeCode(code), reason);
      },
    },
  });
  /** Sulla porta di prima, se è libera; altrimenti (0) ne sceglie una Bun e la riporta in server.port. */
  const listen = (want: number | null | undefined, tls?: { cert: string; key: string }) => {
    if (want)
      try {
        return serve(want, tls);
      } catch {
        /* occupata nel frattempo da un altro programma */
      }
    return serve(0, tls);
  };
  const secure = (want: number | null | undefined) => {
    if (!previewTls) return null;
    try {
      return listen(want, previewTls);
    } catch (e) {
      console.error(`anteprima https di :${port}: ${(e as Error).message}`);
      return null;
    }
  };
  const cert = previewTls?.cert ?? null;
  let p = proxies.get(port);
  const was = kept[port];
  if (!p) proxies.set(port, (p = { plain: listen(was?.plain), secure: secure(was?.tls), cert, usedAt: 0, sockets: 0 }));
  else if (p.cert !== cert) {
    // il certificato è arrivato o è stato rinnovato dopo: si riapre solo la parte https, sulla stessa porta
    const at = p.secure?.port ?? was?.tls;
    p.secure?.stop(true);
    p.secure = secure(at);
    p.cert = cert;
  }
  p.usedAt = Date.now();
  const r = { proxyPort: p.plain.port as number, tlsPort: (p.secure?.port as number | undefined) ?? null };
  // senza certificato (per ora) la porta https di prima resta scritta: serve quando il certificato arriva
  const now: Kept = { plain: r.proxyPort, tls: r.tlsPort ?? was?.tls ?? null };
  if (was?.plain !== now.plain || was.tls !== now.tls) {
    kept[port] = now;
    saveKept();
  }
  return r;
}

/** Collega il WebSocket del browser a quello del sito: prima si apre quello del sito, così se rifiuta lo si sa subito. */
async function bridge(req: Request, srv: Bun.Server<Wire>, target: string, from: Headers): Promise<Response | undefined> {
  const headers: Record<string, string> = {};
  for (const name of ["host", "origin", "cookie", "user-agent"]) {
    const v = from.get(name);
    if (v) headers[name] = v;
  }
  const protocols = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  const up = new WebSocket(target, { headers, protocols });
  up.binaryType = "arraybuffer";
  const early: Wire["early"] = [];
  up.onmessage = (e) => void early.push(e.data);
  const open = await new Promise<boolean>((done) => {
    up.onopen = () => done(true);
    up.onerror = () => done(false);
    up.onclose = () => done(false);
    setTimeout(() => done(false), 5000);
  });
  if (!open) {
    up.close();
    return new Response("il sito non accetta il collegamento", { status: 502 });
  }
  // Bun ripete al browser il primo protocollo chiesto: gli si lascia solo quello scelto dal sito
  if (up.protocol) req.headers.set("sec-websocket-protocol", up.protocol);
  else req.headers.delete("sec-websocket-protocol");
  if (srv.upgrade(req, { data: { up, early } })) return undefined;
  up.close();
  return new Response("collegamento non riuscito", { status: 400 });
}

// ------------------------------------------------------------------ riassunto dei progetti (home)

export type GitSummary = { isRepo: boolean; branch: string | null; dirty: number; ahead: number; behind: number };
/** ports: le porte aperte; sites: quelle che servono una pagina (la Plancia mostra solo queste nella card) */
export type ProjectSummary = GitSummary & { ports: number[]; sites: number[] };

/** Ramo e file modificati con un solo `git status`, senza prendere il lock dell'indice (gli agenti ci lavorano). */
async function gitSummary(path: string): Promise<GitSummary> {
  const none: GitSummary = { isRepo: false, branch: null, dirty: 0, ahead: 0, behind: 0 };
  if (!path) return none;
  const proc = Bun.spawn([...GIT, "-C", path, "status", "--porcelain=v2", "--branch"], {
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  const timer = setTimeout(() => proc.kill(), 5_000);
  const text = await new Response(proc.stdout).text();
  const code = await proc.exited;
  clearTimeout(timer);
  if (code !== 0) return none;
  const out: GitSummary = { ...none, isRepo: true };
  for (const line of text.split("\n")) {
    if (line.startsWith("# branch.head ")) {
      const head = line.slice(14);
      out.branch = head === "(detached)" ? null : head;
    } else if (line.startsWith("# branch.ab ")) {
      const [a, b] = line.slice(12).split(" ");
      out.ahead = Math.abs(Number(a) || 0);
      out.behind = Math.abs(Number(b) || 0);
    } else if (line && !line.startsWith("#")) out.dirty++;
  }
  return out;
}

let summaryCache: { at: number; value: Promise<Record<string, ProjectSummary>> } | null = null;
const SUMMARY_TTL = 20_000;

/** Per ogni progetto: ramo, file modificati, commit avanti/indietro e porte dei suoi server. In cache 20 s. */
export function projectsSummary(fresh = false): Promise<Record<string, ProjectSummary>> {
  if (!fresh && summaryCache && Date.now() - summaryCache.at < SUMMARY_TTL) return summaryCache.value;
  const value = (async () => {
    const projects = (await inventory().catch(() => null))?.projects ?? [];
    const [gits, ports] = await Promise.all([Promise.all(projects.map((p) => gitSummary(p.path).catch(() => null))), listPorts().catch(() => [])]);
    const out: Record<string, ProjectSummary> = {};
    projects.forEach((p, i) => {
      out[p.id] = {
        ...(gits[i] ?? { isRepo: false, branch: null, dirty: 0, ahead: 0, behind: 0 }),
        ports: ports.filter((x) => x.projectId === p.id).map((x) => x.port),
        sites: ports.filter((x) => x.projectId === p.id && x.web).map((x) => x.port),
      };
    });
    return out;
  })();
  summaryCache = { at: Date.now(), value };
  value.catch(() => (summaryCache = null));
  return value;
}
