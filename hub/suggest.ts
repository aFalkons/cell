/**
 * Suggerimenti del composer, come il popup dell'app Ghostex:
 *  - `/`  comandi di Claude Code, comandi personalizzati (.claude/commands) e skill della sessione;
 *  - `@`  file e cartelle del progetto della sessione.
 * Skill e file vengono da Ghostex (`read-session-chat-skills` / `read-session-chat-files`) e restano in
 * cache qualche minuto per sessione: digitando non si rilancia la CLI a ogni lettera.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { BadRequest, cliJson } from "./gx.ts";

export type Suggestion = { label: string; insert: string; detail?: string; section?: string };

type RawSkills = { agentId?: string; skills?: { name: string; description?: string; invocation?: string; skillFilePath?: string }[] };
type RawFiles = { rootPath?: string; truncated?: boolean; files?: string[] };

/** Comandi di Claude Code che hanno senso anche mandati dalla chat. */
const CLAUDE_COMMANDS: [string, string][] = [
  ["compact", "riassume la conversazione e libera contesto"],
  ["clear", "svuota la conversazione e riparte"],
  ["context", "quanto contesto è occupato"],
  ["cost", "costo e durata della sessione"],
  ["usage", "uso del piano e limiti"],
  ["model", "cambia modello (es. /model opus)"],
  ["init", "crea CLAUDE.md per il progetto"],
  ["review", "revisione di una pull request"],
  ["security-review", "revisione di sicurezza delle modifiche"],
  ["memory", "apre i file di memoria"],
  ["rewind", "torna a un punto precedente"],
  ["resume", "riprende un'altra conversazione"],
  ["status", "versione, modello, account"],
  ["agents", "gestisce i subagenti"],
  ["mcp", "server MCP collegati"],
  ["permissions", "regole dei permessi"],
  ["export", "esporta la conversazione"],
  ["doctor", "controlla l'installazione"],
  ["help", "elenco dei comandi"],
];

const TTL_SKILLS = 5 * 60_000;
const TTL_FILES = 30_000;
const cache = new Map<string, { at: number; value: unknown }>();

async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Prima riga utile di un .md: `description:` del frontmatter, altrimenti la prima riga di testo. */
function describe(file: string): string | undefined {
  try {
    const text = readFileSync(file, "utf8").slice(0, 2000);
    const fm = text.match(/^---\n([\s\S]*?)\n---/);
    const desc = fm?.[1].match(/^description:\s*(.+)$/m)?.[1];
    if (desc) return desc.replace(/^["']|["']$/g, "").trim();
    return text.replace(/^---[\s\S]*?---/, "").split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean)?.slice(0, 120);
  } catch {
    return undefined;
  }
}

/** Comandi personalizzati: `<dir>/**.md`, le sottocartelle diventano `cartella:nome`. */
function customCommands(dir: string): { name: string; description?: string }[] {
  if (!existsSync(dir)) return [];
  const out: { name: string; description?: string }[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (e.endsWith(".md")) out.push({ name: relative(dir, p).slice(0, -3).split("/").join(":"), description: describe(p) });
    }
  };
  walk(dir);
  return out;
}

/** Un nome contro un modello con gli `*`, in tempo proporzionale alle due lunghezze (una regex può non finire mai). */
export function wild(name: string, glob: string): boolean {
  let n = 0;
  let g = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (glob[g] === "*") {
      star = g++;
      mark = n;
    } else if (glob[g] === name[n]) {
      n++;
      g++;
    } else if (star >= 0) {
      g = star + 1;
      n = ++mark;
    } else return false;
  }
  while (glob[g] === "*") g++;
  return g === glob.length;
}

/** Il percorso comincia con la regola, pezzo per pezzo; `**` vale zero o più cartelle. */
function under(path: string[], rule: string[]): boolean {
  let at = new Set([0]); // dove può essere arrivata la regola nel percorso
  for (const piece of rule) {
    const next = new Set<number>();
    for (const i of at)
      if (piece === "**") for (let k = i; k <= path.length; k++) next.add(k);
      else if (i < path.length && wild(path[i], piece)) next.add(i + 1);
    if (!next.size) return false;
    at = next;
  }
  return true;
}

/**
 * Le regole semplici del .gitignore alla radice (nomi, cartelle, `*`). Ghostex elenca anche i file
 * ignorati quando il progetto non è un repo git: non si nascondono, finiscono in fondo alla lista.
 */
export function ignoredBy(root: string): (path: string) => boolean {
  let text = "";
  try {
    text = readFileSync(join(root, ".gitignore"), "utf8");
  } catch {
    // niente .gitignore
  }
  const rules = text
    .slice(0, 200_000)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("!"))
    .slice(0, 1000)
    .map((l) => ({ anchored: l.slice(0, -1).includes("/"), pieces: l.split("/").filter(Boolean) }));
  return (path) => {
    const parts = path.split("/").filter(Boolean);
    return rules.some((r) => (r.anchored ? under(parts, r.pieces) : parts.some((p) => wild(p, r.pieces[0] ?? ""))));
  };
}

async function files(id: string): Promise<{ root: string; paths: string[]; ignored: Set<string>; truncated: boolean }> {
  return cached(`files:${id}`, TTL_FILES, async () => {
    const raw = await cliJson<RawFiles>(["read-session-chat-files", id, "--json"], 20_000);
    const set = new Set<string>();
    for (const f of raw.files ?? []) {
      set.add(f);
      // anche le cartelle, con la barra finale (Claude Code accetta @cartella/)
      for (let d = dirname(f); d !== "." && d !== "/"; d = dirname(d)) set.add(`${d}/`);
    }
    const root = raw.rootPath ?? "";
    const isIgnored = ignoredBy(root);
    const paths = [...set];
    return { root, paths, ignored: new Set(paths.filter(isIgnored)), truncated: !!raw.truncated };
  });
}

async function slash(id: string): Promise<Suggestion[]> {
  return cached(`slash:${id}`, TTL_SKILLS, async () => {
    const raw = await cliJson<RawSkills>(["read-session-chat-skills", id, "--json"], 20_000);
    const claude = (raw.agentId ?? "claude") === "claude";
    const out: Suggestion[] = [];
    if (claude) {
      for (const [name, detail] of CLAUDE_COMMANDS) out.push({ label: `/${name}`, insert: `/${name}`, detail, section: "Comandi" });
      const root = (await files(id).catch(() => null))?.root;
      const custom = [...customCommands(join(homedir(), ".claude/commands")), ...(root ? customCommands(join(root, ".claude/commands")) : [])];
      for (const c of custom) out.push({ label: `/${c.name}`, insert: `/${c.name}`, detail: c.description, section: "Comandi tuoi" });
    }
    const seen = new Set<string>();
    for (const s of raw.skills ?? []) {
      if (seen.has(s.name)) continue;
      seen.add(s.name);
      const insert = s.invocation ?? `${claude ? "/" : "$"}${s.name}`;
      out.push({ label: insert, insert, detail: s.description ?? (s.skillFilePath ? describe(s.skillFilePath) : undefined), section: "Skill" });
    }
    return out; // ogni riga porta la sua sezione: il telefono mette il titolo dove il gruppo cambia
  });
}

/** Punteggio di un percorso per la ricerca (più basso = meglio), null se non c'entra. */
function score(path: string, q: string): number | null {
  if (!q) return path.split("/").length * 10 + (path.endsWith("/") ? 0 : 5); // vuoto: prima le cose in alto
  const p = path.toLowerCase();
  // "shell/we": dentro la cartella, prima il contenuto diretto (la cartella stessa no)
  const slash = q.lastIndexOf("/");
  if (slash >= 0) {
    const dir = q.slice(0, slash + 1);
    const rest = q.slice(slash + 1);
    if (p === dir || !p.startsWith(dir)) return p.includes(q) ? 50 + p.length / 1000 : null;
    const inside = p.slice(dir.length);
    if (rest && !inside.startsWith(rest)) return inside.includes(rest) ? 20 + p.length / 1000 : null;
    return inside.replace(/\/$/, "").split("/").length * 10 + p.length / 1000;
  }
  const name = basename(p.replace(/\/$/, ""));
  if (name.startsWith(q)) return 0 + p.length / 1000;
  if (name.includes(q)) return 1 + p.length / 1000;
  if (p.includes(q)) return 2 + p.length / 1000;
  // lettere sparse: nel nome sempre ("srvts" → server.ts), nel percorso solo per ricerche corte
  // ("hubsrv" → hub/server.ts): con parole lunghe pescherebbe file a caso
  const within = (s: string) => {
    let i = 0;
    for (const ch of s) if (ch === q[i]) i++;
    return i === q.length;
  };
  if (within(name)) return 3 + p.length / 1000;
  return q.length <= 6 && within(p) ? 4 + p.length / 1000 : null;
}

export async function suggest(id: string, kind: string | null, query: string): Promise<{ items: Suggestion[]; truncated?: boolean }> {
  if (kind === "slash") return { items: await slash(id) };
  if (kind !== "file") throw new BadRequest("kind: slash o file");
  const q = query.toLowerCase().replace(/^@/, "");
  const { paths, ignored, truncated } = await files(id);
  const ranked: [number, string][] = [];
  for (const p of paths) {
    const s = score(p, q);
    if (s != null) ranked.push([s + (ignored.has(p) ? 1000 : 0), p]);
  }
  ranked.sort((a, b) => a[0] - b[0]);
  const items = ranked.slice(0, 40).map(([, p]) => {
    const dir = p.endsWith("/");
    const name = basename(p.replace(/\/$/, "")) + (dir ? "/" : "");
    const parent = dirname(p.replace(/\/$/, ""));
    return { label: name, insert: `@${p}`, detail: parent === "." ? undefined : parent };
  });
  return { items, truncated };
}
