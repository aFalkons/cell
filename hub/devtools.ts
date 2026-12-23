/**
 * Sviluppo per la Plancia: GitHub con `gh` (già autenticato sul Mac), Docker con la sua
 * CLI, notizie (feed RSS/Atom) chieste dal Mac perché dal telefono il CORS le blocca. Tutto in sola lettura tranne
 * avviare/fermare un container.
 */

import { lookup } from "node:dns/promises";
import { BadRequest, CliError, readSome } from "./gx.ts";

async function sh(cmd: string[], timeoutMs = 20_000): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}` } });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { code, out, err };
}

/** Una cache per chiave: chi chiede entro `ms` riceve la stessa risposta (e una richiesta sola in volo). */
function cached<T>(ms: number, fn: () => Promise<T>) {
  let at = 0;
  let value: T | null = null;
  let inflight: Promise<T> | null = null;
  return (force = false): Promise<T> => {
    if (!force && value && Date.now() - at < ms) return Promise.resolve(value);
    inflight ??= fn()
      .then((v) => ((value = v), (at = Date.now()), v))
      .finally(() => (inflight = null));
    return inflight;
  };
}

// ------------------------------------------------------------------ GitHub

export type PR = { repo: string; number: number; title: string; url: string; draft: boolean; review: string | null; checks: string | null; updated: string };
export type GitHub = { user: string; review: PR[]; mine: PR[]; at: number };

const QUERY = `query {
  viewer { login }
  review: search(query: "is:pr is:open review-requested:@me archived:false", type: ISSUE, first: 15) { nodes { ...pr } }
  mine: search(query: "is:pr is:open author:@me archived:false", type: ISSUE, first: 15) { nodes { ...pr } }
}
fragment pr on PullRequest {
  number title url isDraft updatedAt reviewDecision
  repository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`;

type Node = { number: number; title: string; url: string; isDraft: boolean; updatedAt: string; reviewDecision: string | null; repository: { nameWithOwner: string }; commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] } };
const toPR = (n: Node): PR => ({
  repo: n.repository.nameWithOwner,
  number: n.number,
  title: n.title,
  url: n.url,
  draft: n.isDraft,
  review: n.reviewDecision,
  checks: n.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
  updated: n.updatedAt,
});

export const github = cached<GitHub>(120_000, async () => {
  const r = await sh(["gh", "api", "graphql", "-f", `query=${QUERY}`]);
  if (r.code !== 0) throw new CliError(/auth|login/i.test(r.err) ? "gh non è collegato: gh auth login" : `gh: ${r.err.trim().slice(0, 200)}`);
  const d = JSON.parse(r.out).data as { viewer: { login: string }; review: { nodes: Node[] }; mine: { nodes: Node[] } };
  return { user: d.viewer.login, review: d.review.nodes.filter((n) => n.number).map(toPR), mine: d.mine.nodes.filter((n) => n.number).map(toPR), at: Date.now() };
});

// ------------------------------------------------------------------ Docker

export type Container = { id: string; name: string; image: string; state: string; status: string; project: string | null };

export function parseDockerPs(out: string): Container[] {
  return out
    .split("\n")
    .filter((l) => l.trim().startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, string>)
    .map((o) => ({
      id: o.ID,
      name: o.Names,
      image: o.Image,
      state: o.State,
      status: o.Status,
      project: o.Labels?.match(/com\.docker\.compose\.project=([^,]+)/)?.[1] ?? null,
    }));
}

export const containers = cached<Container[]>(3000, async () => {
  const r = await sh(["docker", "ps", "-a", "--format", "{{json .}}"], 10_000);
  if (r.code !== 0) throw new CliError(/daemon|connect/i.test(r.err) ? "Docker non è acceso" : `docker: ${r.err.trim().slice(0, 200)}`);
  return parseDockerPs(r.out).sort((a, b) => (a.state === "running" ? 0 : 1) - (b.state === "running" ? 0 : 1) || a.name.localeCompare(b.name));
});

export async function dockerAction(id: unknown, action: unknown): Promise<{ ok: true }> {
  if (typeof id !== "string" || !/^[0-9a-f]{6,64}$/.test(id)) throw new BadRequest("container non valido");
  if (action !== "start" && action !== "stop" && action !== "restart") throw new BadRequest("azione non valida");
  const known = (await containers(true)).some((c) => c.id.startsWith(id) || id.startsWith(c.id));
  if (!known) throw new BadRequest("container non trovato");
  const r = await sh(["docker", action, id], 60_000);
  if (r.code !== 0) throw new CliError(`docker ${action}: ${r.err.trim().slice(0, 200)}`);
  containers(true).catch(() => {});
  return { ok: true };
}

// ------------------------------------------------------------------ feed RSS / Atom

/** error: quel feed non si è letto (non risponde, non è un feed) e non ci sono notizie di prima da mostrare. */
export type FeedItem = { title: string; link: string; at: number | null; source: string; error?: string };
const feedCache = new Map<string, { at: number; items: FeedItem[] }>();

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d{1,7});/g, (all, n) => (Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : all))
    .trim();

/** Quello che c'è fra <name …> e </name>, a partire da `from`. indexOf e non regex: un feed rotto apposta non blocca l'hub. */
function inside(xml: string, low: string, name: string, from = 0): { text: string; end: number } | null {
  for (let at = low.indexOf(`<${name}`, from); at >= 0; at = low.indexOf(`<${name}`, at + 1)) {
    if (!/[\s>]/.test(low[at + name.length + 1] ?? "")) continue; // <items>, <title2>
    const start = low.indexOf(">", at);
    const end = start < 0 ? -1 : low.indexOf(`</${name}>`, start);
    return end < 0 ? null : { text: xml.slice(start + 1, end), end: end + name.length + 3 };
  }
  return null;
}

/** RSS 2.0 e Atom, quanto basta per titolo, link e data (niente HTML del corpo). */
export function parseFeed(xml: string, source: string): FeedItem[] {
  const low = xml.toLowerCase();
  const kind = inside(xml, low, "item") ? "item" : "entry";
  const out: FeedItem[] = [];
  for (let b = inside(xml, low, kind); b && out.length < 30; b = inside(xml, low, kind, b.end)) {
    const block = b.text;
    const lower = block.toLowerCase();
    const tag = (name: string) => decode((inside(block, lower, name)?.text ?? "").slice(0, 2000));
    const atomLink = block.slice(0, 8000).match(/<link[^>]*href="([^"]+)"/i)?.[1];
    const t = Date.parse(tag("pubdate") || tag("updated") || tag("published") || tag("dc:date"));
    out.push({ title: tag("title"), link: tag("link") || atomLink || "", at: Number.isNaN(t) ? null : t, source });
  }
  return out;
}

const FEED_MAX = 2_000_000;

/** Un indirizzo che non è di Internet: questo Mac, la rete di casa, Tailscale. I feed sono roba pubblica. */
export function isPrivate(ip: string): boolean {
  const v4 = ip.replace(/^::ffff:/i, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [a, b] = v4.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
  }
  return !/^[23]/.test(ip); // in IPv6 gli indirizzi pubblici cominciano per 2 o 3
}

/** Il testo di un feed. I rimandi si seguono a mano: anche dove portano deve essere pubblico. */
async function fetchFeed(address: string, refuse: (ip: string) => boolean): Promise<string> {
  let u = new URL(address);
  for (let hop = 0; hop < 5; hop++) {
    if (!/^https?:$/.test(u.protocol)) break;
    const ips = await lookup(u.hostname.replace(/^\[|\]$/g, ""), { all: true });
    if (!ips.length || ips.some((x) => refuse(x.address))) throw new Error("non è su Internet");
    const r = await fetch(u, { redirect: "manual", headers: { "user-agent": "cell-agent (uso personale)" }, signal: AbortSignal.timeout(10_000) });
    const to = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
    if (to) {
      await r.body?.cancel();
      u = new URL(to, u);
      continue;
    }
    if (!r.ok) throw new Error(`risponde ${r.status}`);
    return readSome(r, FEED_MAX);
  }
  throw new Error("risponde con troppi rimandi");
}

/** `refuse` si cambia solo nei test, dove il feed sta su questo Mac. */
export async function feeds(urls: string[], refuse = isPrivate): Promise<FeedItem[]> {
  const list = urls.filter((u) => /^https?:\/\/\S+$/.test(u) && URL.canParse(u)).slice(0, 10);
  if (!list.length) throw new BadRequest("nessun indirizzo di feed valido");
  const all = await Promise.all(
    list.map(async (u) => {
      const hit = feedCache.get(u);
      if (hit && Date.now() - hit.at < 15 * 60_000) return hit.items;
      try {
        const xml = await fetchFeed(u, refuse);
        if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(xml)) throw new Error("non è un feed RSS o Atom");
        const name = decode((inside(xml, xml.toLowerCase(), "title")?.text ?? "").slice(0, 500)) || new URL(u).hostname;
        const items = parseFeed(xml, name);
        feedCache.set(u, { at: Date.now(), items });
        if (feedCache.size > 50) feedCache.delete(feedCache.keys().next().value!);
        return items;
      } catch (e) {
        if (hit) return hit.items;
        const why = /^(risponde|non è)/.test((e as Error).message) ? (e as Error).message : "non risponde";
        return [{ title: "", link: "", at: null, source: new URL(u).hostname, error: why }];
      }
    }),
  );
  return all.flat().sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 60);
}

// ------------------------------------------------------------------ rotte

const json = (data: unknown, status = 200) => Response.json(data, { status });

export async function devApi(req: Request, url: URL): Promise<Response | null> {
  const p = url.pathname;
  if (p === "/api/dev/github" && req.method === "GET") return json(await github(url.searchParams.get("force") === "1"));
  if (p === "/api/dev/docker" && req.method === "GET") return json(await containers());
  if (p === "/api/dev/docker" && req.method === "POST") {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return json(await dockerAction(b.id, b.action));
  }
  if (p === "/api/dev/feeds" && req.method === "GET") return json(await feeds(url.searchParams.getAll("url")));
  if (p === "/api/dev/open" && req.method === "POST") {
    // apre un link (PR, articolo) sul Mac: solo http(s)
    const u = String(((await req.json().catch(() => ({}))) as Record<string, unknown>).url ?? "");
    if (!/^https?:\/\/\S+$/.test(u)) throw new BadRequest("indirizzo non valido");
    const r = await sh(["open", u]);
    if (r.code !== 0) throw new CliError("non si apre");
    return json({ ok: true });
  }
  return null;
}
