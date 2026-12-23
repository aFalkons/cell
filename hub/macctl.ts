/**
 * Il Mac per la Plancia, senza permessi speciali:
 * - `cellctl` (helper Swift in hub/helpers, compilato qui la prima volta): Mission Control, App Exposé, Mostra
 *   scrivania, Launchpad, blocco schermo, luminosità, chi usa microfono e videocamera ("In onda");
 * - processi: i più pesanti, e chiuderne uno (solo dei tuoi);
 * - testi delle canzoni sincronizzati da LRCLIB (lrclib.net, gratuito, senza account).
 */

import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { BadRequest, CliError } from "./gx.ts";
import { listApps } from "./deck.ts";

const SOURCE = join(import.meta.dir, "helpers/cellctl.swift");
const BIN_DIR = join(homedir(), ".cache/cell-agent/bin");
const BIN = join(BIN_DIR, "cellctl");

async function sh(cmd: string[], timeoutMs = 8000): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { code, out, err };
}

// ------------------------------------------------------------------ cellctl

let building: Promise<void> | null = null;

/** Compila l'helper se manca o se il sorgente è più nuovo (swiftc, circa 10 s la prima volta). */
export function ensureHelper(): Promise<void> {
  const fresh = existsSync(BIN) && statSync(BIN).mtimeMs >= statSync(SOURCE).mtimeMs;
  if (fresh) return Promise.resolve();
  building ??= (async () => {
    mkdirSync(BIN_DIR, { recursive: true });
    const r = await sh(["/usr/bin/swiftc", "-O", "-o", BIN, SOURCE], 180_000);
    if (r.code !== 0) throw new CliError(`cellctl non compila: ${r.err.trim().split("\n").slice(-3).join(" ").slice(0, 300)}`);
  })().finally(() => (building = null));
  return building;
}

async function cellctl(args: string[], timeoutMs = 5000): Promise<string> {
  await ensureHelper();
  const r = await sh([BIN, ...args], timeoutMs);
  if (r.code !== 0) throw new CliError(r.err.trim() || `cellctl ${args[0]}: uscito con ${r.code}`);
  return r.out.trim();
}

export type DockWhat = "mission" | "expose" | "desktop" | "launchpad";
export const dock = (what: DockWhat) => cellctl(["dock", what]);
export const lockScreen = () => cellctl(["lock"]);

/** Luminosità dello schermo integrato, 0–100. Con `value` la imposta; sempre restituisce quella di adesso. */
export async function brightness(value?: number): Promise<number> {
  const out = await cellctl(value == null ? ["brightness"] : ["brightness", (Math.max(0, Math.min(100, value)) / 100).toFixed(3)]);
  return Math.round(Number(out) * 100);
}

export type Privacy = { mic: { id: string; name: string }[]; camera: string[]; at: number };
let privacyCache: Privacy | null = null;

/** Chi usa microfono e videocamera adesso (gli stessi pallini arancio e verde della barra dei menu). */
export async function privacy(): Promise<Privacy> {
  if (privacyCache && Date.now() - privacyCache.at < 1500) return privacyCache;
  const o = JSON.parse(await cellctl(["privacy"])) as { mic: string[]; camera: string[] };
  const apps = await listApps().catch(() => []);
  const name = (id: string) => apps.find((a) => a.bundleId === id)?.name ?? id.split(".").pop() ?? id;
  // l'ascolto di "Ehi Siri" e la dettatura di sistema tengono il microfono sempre aperto: non sono "in onda"
  const system = /^com\.apple\.(CoreSpeech|corespeechd|siri|assistant|speech|SpeechRecognition|accessibility\.heard)/i;
  privacyCache = { mic: o.mic.filter((id) => id !== "?" && !system.test(id)).map((id) => ({ id, name: name(id) })), camera: o.camera, at: Date.now() };
  return privacyCache;
}

// ------------------------------------------------------------------ processi

export type Proc = { pid: number; name: string; cpu: number; mem: number; mine: boolean };

/** I processi più pesanti, per CPU o per memoria (rss in byte). */
export function parsePs(out: string, me: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of out.split("\n").slice(1)) {
    const m = line.trim().match(/^(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    procs.push({ pid: Number(m[1]), mine: m[2] === me, cpu: Number(m[3]), mem: Number(m[4]) * 1024, name: m[5].trim() });
  }
  return procs;
}

export async function topProcs(by: "cpu" | "mem" = "cpu", n = 12): Promise<Proc[]> {
  const r = await sh(["/bin/ps", "-Aceo", "pid,user,pcpu,rss,comm", by === "cpu" ? "-r" : "-m"]);
  if (r.code !== 0) throw new CliError("ps non risponde");
  return parsePs(r.out, userInfo().username)
    .filter((p) => p.pid !== process.pid && p.name !== "ps")
    .slice(0, Math.max(1, Math.min(40, n)));
}

/** Chiude un processo tuo (SIGTERM). Mai quelli di sistema o di altri utenti, mai l'hub stesso. */
export async function killProc(pid: unknown): Promise<{ ok: true; name: string }> {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 2) throw new BadRequest("processo non valido");
  if (pid === process.pid) throw new BadRequest("questo è l'hub: se lo chiudi il telefono perde il Mac");
  const r = await sh(["/bin/ps", "-o", "user=,comm=", "-p", String(pid)]);
  const [user, ...rest] = r.out.trim().split(/\s+/);
  if (r.code !== 0 || !user) throw new BadRequest("il processo non c'è più");
  if (user !== userInfo().username) throw new BadRequest("non è un tuo processo: lo lascio stare");
  try {
    process.kill(pid, "SIGTERM");
  } catch (e) {
    throw new CliError(`non si chiude: ${(e as Error).message}`);
  }
  return { ok: true, name: rest.join(" ").split("/").pop() ?? String(pid) };
}

// ------------------------------------------------------------------ testi delle canzoni (LRCLIB)

export type Lyrics = { synced: { t: number; line: string }[] | null; plain: string | null; source: "lrclib" | null };
const lyricsCache = new Map<string, Lyrics>();

/** "[01:23.45] testo" → secondi e riga. */
export function parseLrc(lrc: string): { t: number; line: string }[] {
  const out: { t: number; line: string }[] = [];
  for (const row of lrc.split("\n")) {
    const stamps = [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const line = row.replace(/\[[^\]]*\]/g, "").trim();
    for (const s of stamps) out.push({ t: Number(s[1]) * 60 + Number(s[2]), line });
  }
  return out.sort((a, b) => a.t - b.t);
}

export async function lyrics(q: { title: string; artist: string; album?: string; duration?: number }): Promise<Lyrics> {
  const title = q.title.trim().slice(0, 200);
  const artist = q.artist.trim().slice(0, 200);
  if (!title) throw new BadRequest("manca il titolo");
  const key = `${artist}\u0000${title}`.toLowerCase();
  const hit = lyricsCache.get(key);
  if (hit) return hit;
  const headers = { "user-agent": "cell-agent (uso personale)" };
  const pick = (o: Record<string, unknown> | null): Lyrics => ({
    synced: typeof o?.syncedLyrics === "string" && o.syncedLyrics ? parseLrc(o.syncedLyrics) : null,
    plain: typeof o?.plainLyrics === "string" && o.plainLyrics ? o.plainLyrics : null,
    source: o ? "lrclib" : null,
  });
  let found: Lyrics = { synced: null, plain: null, source: null };
  try {
    const u = new URL("https://lrclib.net/api/get");
    u.searchParams.set("track_name", title);
    u.searchParams.set("artist_name", artist);
    if (q.album) u.searchParams.set("album_name", q.album);
    if (q.duration) u.searchParams.set("duration", String(Math.round(q.duration)));
    const r = await fetch(u, { headers, signal: AbortSignal.timeout(8000) });
    if (r.ok) found = pick((await r.json()) as Record<string, unknown>);
    if (!found.synced && !found.plain) {
      // senza corrispondenza esatta (titoli con "(feat. …)", durate diverse) si cerca per testo
      const s = new URL("https://lrclib.net/api/search");
      s.searchParams.set("q", `${artist} ${title.replace(/\s*[([].*?[)\]]/g, "")}`.trim());
      const rs = await fetch(s, { headers, signal: AbortSignal.timeout(8000) });
      const list = rs.ok ? ((await rs.json()) as Record<string, unknown>[]) : [];
      found = pick(list.find((x) => x.syncedLyrics) ?? list[0] ?? null);
    }
  } catch {
    return found; // senza rete non si mette in memoria: si riprova al prossimo brano
  }
  if (lyricsCache.size > 60) lyricsCache.delete(lyricsCache.keys().next().value!);
  lyricsCache.set(key, found);
  return found;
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

export async function macApi(req: Request, url: URL): Promise<Response | null> {
  const p = url.pathname;
  const q = (k: string) => url.searchParams.get(k) ?? "";
  if (p === "/api/mac/privacy" && req.method === "GET") return json(await privacy());
  if (p === "/api/mac/brightness" && req.method === "GET") return json({ value: await brightness() });
  if (p === "/api/mac/brightness" && req.method === "POST") {
    const v = (await body(req)).value;
    if (typeof v !== "number" || !Number.isFinite(v)) throw new BadRequest("luminosità non valida");
    return json({ value: await brightness(v) });
  }
  if (p === "/api/mac/procs" && req.method === "GET") return json(await topProcs(q("by") === "mem" ? "mem" : "cpu", Number(q("n")) || 12));
  if (p === "/api/mac/procs/kill" && req.method === "POST") return json(await killProc((await body(req)).pid));
  if (p === "/api/mac/lyrics" && req.method === "GET") return json(await lyrics({ title: q("title"), artist: q("artist"), album: q("album") || undefined, duration: Number(q("duration")) || undefined }));
  return null;
}
