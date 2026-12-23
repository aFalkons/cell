/**
 * Colpo d'occhio sul Mac per la Home della Plancia:
 * - le quote di Claude (limite delle 5 ore e della settimana), come `/usage` in Claude Code;
 * - lo stato del Mac: CPU, memoria, batteria, rete.
 *
 * Quote: si legge il login di Claude Code dal Portachiavi (voce "Claude Code-credentials", la stessa che usa
 * Claude Code) e si chiede l'uso ad api.anthropic.com. Il token resta qui: non va al telefono, non finisce nei log
 * e non si rinnova mai (lo fa Claude Code da sé; rinnovarlo qui potrebbe chiudergli la sessione).
 */

import { cpus } from "node:os";

const json = (data: unknown, status = 200) => Response.json(data, { status });

async function sh(cmd: string[], timeoutMs = 5000): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  clearTimeout(timer);
  return { code, out };
}

// ------------------------------------------------------------------ quote di Claude

export type Limit = { kind: "session" | "weekly" | "weekly_model" | "other"; label: string; percent: number; resetsAt: number | null; windowSec: number | null };
export type Quota = { plan: string; limits: Limit[]; updatedAt: number | null; error?: string };

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
/** Ogni quanto si richiede: l'uso si muove piano e il servizio non va martellato */
const QUOTA_TTL = 3 * 60_000;

const iso = (s: unknown) => (typeof s === "string" && !Number.isNaN(Date.parse(s)) ? Date.parse(s) : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Le due forme che la risposta ha avuto: `limits: [...]` (nuova) e `five_hour` / `seven_day` (vecchia). */
export function parseUsage(body: unknown): Limit[] {
  const o = (body ?? {}) as Record<string, unknown>;
  const out: Limit[] = [];
  if (Array.isArray(o.limits)) {
    for (const l of o.limits as Record<string, unknown>[]) {
      const kind = l?.kind;
      const model = ((l?.scope as Record<string, unknown>)?.model as Record<string, unknown>)?.display_name;
      if (kind === "session") out.push({ kind: "session", label: "5 ore", percent: num(l.percent) ?? 0, resetsAt: iso(l.resets_at), windowSec: 5 * 3600 });
      else if (kind === "weekly_all") out.push({ kind: "weekly", label: "Settimana", percent: num(l.percent) ?? 0, resetsAt: iso(l.resets_at), windowSec: 7 * 86400 });
      else if (kind === "weekly_scoped") out.push({ kind: "weekly_model", label: `Settimana · ${typeof model === "string" ? model : "modello"}`, percent: num(l.percent) ?? 0, resetsAt: iso(l.resets_at), windowSec: 7 * 86400 });
      else out.push({ kind: "other", label: String(kind ?? "Limite"), percent: num(l?.percent) ?? 0, resetsAt: iso(l?.resets_at), windowSec: null });
    }
  }
  if (!out.length) {
    for (const [key, kind, label, windowSec] of [
      ["five_hour", "session", "5 ore", 5 * 3600],
      ["seven_day", "weekly", "Settimana", 7 * 86400],
      ["seven_day_opus", "weekly_model", "Settimana · Opus", 7 * 86400],
    ] as const) {
      const v = o[key] as Record<string, unknown> | null | undefined;
      if (v && typeof v === "object") out.push({ kind, label, percent: num(v.utilization) ?? 0, resetsAt: iso(v.resets_at), windowSec });
    }
  }
  return out;
}

export function planLabel(sub: unknown, tier: unknown): string {
  const names: Record<string, string> = { max: "Max", pro: "Pro", team: "Team", enterprise: "Enterprise" };
  const s = typeof sub === "string" ? (names[sub] ?? sub) : "";
  const x = typeof tier === "string" ? tier.match(/max_(\d+x)/)?.[1] : undefined;
  return [s, x].filter(Boolean).join(" ") || "Claude";
}

type Creds = { token: string; expiresAt: number | null; plan: string };

/** Il login di Claude Code: dal Portachiavi (macOS). null se manca o non si legge. */
async function readCreds(): Promise<Creds | null> {
  const r = await sh(["/usr/bin/security", "find-generic-password", "-s", "Claude Code-credentials", "-w"]);
  if (r.code !== 0 || !r.out.trim()) return null;
  try {
    const o = (JSON.parse(r.out.trim()) as { claudeAiOauth?: Record<string, unknown> }).claudeAiOauth;
    if (!o || typeof o.accessToken !== "string" || !o.accessToken) return null;
    return { token: o.accessToken, expiresAt: num(o.expiresAt), plan: planLabel(o.subscriptionType, o.rateLimitTier) };
  } catch {
    return null;
  }
}

let quota: Quota | null = null;
let quotaAt = 0;
let quotaWait = 0; // dopo un 429: niente richieste prima di questo istante
let inflight: Promise<Quota> | null = null;

async function fetchQuota(): Promise<Quota> {
  const keep = (error: string, plan = quota?.plan ?? "Claude"): Quota => ({ plan, limits: quota?.limits ?? [], updatedAt: quota?.updatedAt ?? null, error });
  const c = await readCreds();
  if (!c) return keep("Accedi a Claude Code sul Mac (claude, poi /login)");
  if (c.expiresAt && c.expiresAt < Date.now()) return keep("Il login di Claude Code è scaduto: apri claude sul Mac e si rinnova", c.plan);
  try {
    const res = await fetch(USAGE_URL, { headers: { authorization: `Bearer ${c.token}`, "anthropic-beta": "oauth-2025-04-20" }, signal: AbortSignal.timeout(10_000) });
    if (res.status === 429 || res.status === 503) {
      const after = Number(res.headers.get("retry-after"));
      quotaWait = Date.now() + (Number.isFinite(after) && after > 0 ? after * 1000 : 5 * 60_000);
      return keep("Troppe richieste: riprovo fra poco", c.plan);
    }
    if (res.status === 401) return keep("Claude ha rifiutato il login: apri claude sul Mac", c.plan);
    if (!res.ok) return keep(`Quote non disponibili (HTTP ${res.status})`, c.plan);
    return { plan: c.plan, limits: parseUsage(await res.json()), updatedAt: Date.now() };
  } catch (e) {
    return keep((e as Error).name === "TimeoutError" ? "Anthropic non risponde" : "Mac senza internet");
  }
}

export async function getQuota(): Promise<Quota> {
  const fresh = quota && Date.now() - quotaAt < QUOTA_TTL;
  if (fresh || (quota && Date.now() < quotaWait)) return quota!;
  inflight ??= fetchQuota()
    .then((q) => {
      quota = q;
      quotaAt = Date.now();
      return q;
    })
    .finally(() => (inflight = null));
  return inflight;
}

// ------------------------------------------------------------------ stato del Mac

export type MacStats = {
  cpu: number | null;
  mem: { used: number; total: number } | null;
  battery: { percent: number; charging: boolean; plugged: boolean } | null;
  net: { rx: number; tx: number } | null;
  /** il disco dei dati (APFS: /System/Volumes/Data), in byte */
  disk: { used: number; total: number } | null;
  at: number;
};
/** Un campione per i grafici: CPU %, memoria %, rete in B/s. */
export type Sample = { t: number; cpu: number | null; mem: number | null; rx: number | null; tx: number | null };

let lastCpu: { idle: number; total: number } | null = null;
function cpuPercent(): number | null {
  const now = cpus().reduce(
    (a, c) => {
      const t = c.times;
      return { idle: a.idle + t.idle, total: a.total + t.user + t.nice + t.sys + t.idle + t.irq };
    },
    { idle: 0, total: 0 },
  );
  const prev = lastCpu;
  // troppo poco tempo dall'ultima lettura (i contatori avanzano a scatti): si tiene il valore di prima
  if (prev && now.total - prev.total < 50) return lastCpuPct;
  lastCpu = now;
  if (!prev) return lastCpuPct;
  lastCpuPct = Math.round(100 * (1 - (now.idle - prev.idle) / (now.total - prev.total)));
  return lastCpuPct;
}
let lastCpuPct: number | null = null;
cpuPercent(); // la prima lettura parte con l'hub: così anche il primo campione ha una differenza da misurare

/** Memoria usata come la conta Monitoraggio Attività: app (attive + inattive "anonime") + wired + compressa. */
export function parseVmStat(out: string, total: number): { used: number; total: number } | null {
  const size = Number(out.match(/page size of (\d+) bytes/)?.[1] ?? 16384);
  const pages = (name: string) => Number(out.match(new RegExp(`${name}:\\s+(\\d+)`))?.[1] ?? NaN);
  const used = (pages("Anonymous pages") - pages("Pages purgeable") + pages("Pages wired down") + pages("Pages occupied by compressor")) * size;
  return Number.isFinite(used) && total > 0 ? { used: Math.max(0, Math.min(total, used)), total } : null;
}

export function parseBattery(out: string): MacStats["battery"] {
  const m = out.match(/(\d+)%;\s*([^;]+);/);
  if (!m) return null; // Mac senza batteria
  return { percent: Number(m[1]), charging: /^charging|finishing/i.test(m[2].trim()), plugged: /AC Power/.test(out) };
}

/** Byte entrati e usciti da tutte le interfacce fisiche (en*), dai contatori di netstat. */
export function parseNetstat(out: string): { rx: number; tx: number } | null {
  let rx = 0;
  let tx = 0;
  const seen = new Set<string>();
  for (const line of out.split("\n").slice(1)) {
    const f = line.trim().split(/\s+/);
    // Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll: solo le righe <Link#>, una per interfaccia
    if (!/^en\d+$/.test(f[0] ?? "") || !f[2]?.startsWith("<Link#") || seen.has(f[0])) continue;
    seen.add(f[0]);
    const n = f.length;
    rx += Number(f[n - 5]) || 0;
    tx += Number(f[n - 2]) || 0;
  }
  return seen.size ? { rx, tx } : null;
}

/** "Filesystem 1024-blocks Used Available Capacity…": usato e totale in byte. */
export function parseDf(out: string): { used: number; total: number } | null {
  const f = out.trim().split("\n").pop()?.trim().split(/\s+/) ?? [];
  const total = Number(f[1]) * 1024;
  const avail = Number(f[3]) * 1024;
  return Number.isFinite(total) && total > 0 && Number.isFinite(avail) ? { used: total - avail, total } : null;
}

const HISTORY = 120; // con un campione ogni 3 s: gli ultimi 6 minuti
const history: Sample[] = [];
let memTotal = 0;
let lastNet: { rx: number; tx: number; at: number } | null = null;
let stats: MacStats | null = null;
let statsAt = 0;

async function sampleMac(): Promise<MacStats> {
  if (!memTotal) memTotal = Number((await sh(["/usr/sbin/sysctl", "-n", "hw.memsize"])).out.trim()) || 0;
  const [vm, batt, net, df] = await Promise.all([sh(["/usr/bin/vm_stat"]), sh(["/usr/bin/pmset", "-g", "batt"]), sh(["/usr/sbin/netstat", "-ibn"]), sh(["/bin/df", "-k", "/System/Volumes/Data"])]);
  const now = Date.now();
  const n = parseNetstat(net.out);
  let rate: MacStats["net"] = null;
  if (n && lastNet && now > lastNet.at) {
    const s = (now - lastNet.at) / 1000;
    rate = { rx: Math.max(0, Math.round((n.rx - lastNet.rx) / s)), tx: Math.max(0, Math.round((n.tx - lastNet.tx) / s)) };
  }
  if (n) lastNet = { ...n, at: now };
  const stats: MacStats = { cpu: cpuPercent(), mem: parseVmStat(vm.out, memTotal), battery: parseBattery(batt.out), net: rate, disk: parseDf(df.out), at: now };
  history.push({ t: now, cpu: stats.cpu, mem: stats.mem ? Math.round((stats.mem.used / stats.mem.total) * 100) : null, rx: rate?.rx ?? null, tx: rate?.tx ?? null });
  if (history.length > HISTORY) history.splice(0, history.length - HISTORY);
  return stats;
}

/** Al massimo un campione ogni 1,5 s, chiunque chieda: la Home chiede ogni 3 s solo mentre è aperta. */
let sampling: Promise<MacStats> | null = null;
export async function getMac(): Promise<MacStats> {
  if (stats && Date.now() - statsAt < 1500) return stats;
  // una lettura sola in volo: due richieste insieme facevano due campioni CPU a pochi ms, il secondo senza differenza
  sampling ??= sampleMac()
    .then((s) => ((stats = s), (statsAt = Date.now()), s))
    .finally(() => (sampling = null));
  return sampling;
}

// ------------------------------------------------------------------ rotte

export async function statusApi(req: Request, url: URL): Promise<Response | null> {
  if (req.method !== "GET") return null;
  if (url.pathname === "/api/quota") return json(await getQuota());
  if (url.pathname === "/api/mac") {
    const m = await getMac();
    // i grafici chiedono anche lo storico (gli ultimi minuti, da quando qualcuno guarda)
    return json(url.searchParams.get("history") === "1" ? { ...m, history } : m);
  }
  return null;
}
