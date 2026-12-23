/**
 * Diario: una pagina Markdown per giorno, in ~/Agenda/diario/AAAA/AAAA-MM-GG.md.
 * Sono file normali: si aprono con qualsiasi programma, durano più dell'app e gli agenti li leggono.
 *
 * Il telefono ne tiene una copia e si sincronizza con una sola chiamata:
 *   POST /api/diary/sync { client, push: [{ date, text, mood, tags, base }], want: [date] }
 *     → { index: { date: mtime }, pages, written: [{ date, hash, mtime }], conflicts: [date], rejected }
 * - `index` sono tutte le pagine sul Mac con l'ora dell'ultima modifica: il telefono chiede (`want`) quelle che non ha
 *   o che sono cambiate, e lascia andare quelle che non ci sono più.
 * - `base` è la versione (hash) da cui il telefono è partito. Se il file intanto è cambiato sul Mac (a mano o da un
 *   agente), le due versioni si uniscono senza perdere niente (mergePages) e la pagina unita torna in `pages`.
 *   Non è un conflitto se il file è ancora quello scritto dallo stesso telefono (risposta persa per strada).
 *
 * GET /api/diary/work?date=AAAA-MM-GG: le sessioni usate e i commit di quel giorno, per progetto.
 */

// Bun 1.3 non ha ancora Temporal (vedi hub/agenda.ts)
import "../shell/web/node_modules/temporal-polyfill/global.js";
import type { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDays } from "../shell/web/src/agenda/core.ts";
import { cleanTags, formatPage, isEmpty, MAX_TEXT, mergePages, parsePage, validDate, type DayWork, type Page } from "../shell/web/src/agenda/diaryFormat.ts";
import { AGENDA_DIR, agenda } from "./agenda.ts";
import { GIT } from "./git.ts";
import { BadRequest, cliJson, run } from "./gx.ts";
import { inventory } from "./inventory.ts";

export type HubPage = Page & { hash: string; mtime: number };
export type Push = { date: string; text: string; mood: number | null; tags: string[]; base: string | null };
export type DiarySync = {
  index: Record<string, number>;
  pages: HubPage[];
  written: { date: string; hash: string | null; mtime: number | null }[];
  conflicts: string[];
  rejected: { date: string; error: string }[];
};

const MAX_PUSH = 500;
const MAX_WANT = 5000;
const FILE = /^(\d{4}-\d{2}-\d{2})\.md$/;
const CLIENT = /^[\w-]{1,64}$/;

const hashOf = (md: string) => Bun.hash(md).toString(36);
const hhmm = (d: Date) => d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });

export function checkPush(raw: unknown): Push {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (!validDate(r.date)) throw new BadRequest("data non valida");
  if (typeof r.text !== "string") throw new BadRequest("testo mancante");
  if (r.text.length > MAX_TEXT) throw new BadRequest("pagina troppo lunga");
  const mood = r.mood == null ? null : Number(r.mood);
  if (mood != null && !(Number.isInteger(mood) && mood >= 1 && mood <= 5)) throw new BadRequest("umore non valido (da 1 a 5)");
  if (r.base != null && typeof r.base !== "string") throw new BadRequest("base non valida");
  return { date: r.date, text: r.text, mood, tags: cleanTags(r.tags), base: (r.base as string | undefined) ?? null };
}

export class DiaryStore {
  constructor(
    readonly dir: string,
    private db: Database,
  ) {
    // l'ultima versione scritta da ogni telefono: serve a riconoscere una risposta persa da un vero conflitto
    db.run("CREATE TABLE IF NOT EXISTS diary_sync (date TEXT PRIMARY KEY, hash TEXT NOT NULL, client TEXT NOT NULL)");
  }

  file(date: string): string {
    return join(this.dir, date.slice(0, 4), `${date}.md`);
  }

  read(date: string): HubPage | null {
    const f = this.file(date);
    let md: string;
    try {
      md = readFileSync(f, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    return { ...parsePage(date, md), hash: hashOf(md), mtime: statSync(f).mtimeMs };
  }

  /** Tutte le pagine con l'ora dell'ultima modifica. */
  index(): Record<string, number> {
    const out: Record<string, number> = {};
    let years: string[];
    try {
      years = readdirSync(this.dir).filter((y) => /^\d{4}$/.test(y));
    } catch {
      return out;
    }
    for (const y of years) {
      for (const name of readdirSync(join(this.dir, y))) {
        const m = name.match(FILE);
        if (!m || !validDate(m[1]) || m[1].slice(0, 4) !== y) continue;
        try {
          out[m[1]] = statSync(join(this.dir, y, name)).mtimeMs;
        } catch {
          // cancellata mentre la leggevamo
        }
      }
    }
    return out;
  }

  /** Scrive (o cancella, se è vuota) e si ricorda chi l'ha scritta. */
  private write(page: Page, client: string): { hash: string | null; mtime: number | null } {
    const f = this.file(page.date);
    if (isEmpty(page)) {
      rmSync(f, { force: true });
      this.db.query("DELETE FROM diary_sync WHERE date = ?").run(page.date);
      return { hash: null, mtime: null };
    }
    const md = formatPage(page);
    mkdirSync(join(this.dir, page.date.slice(0, 4)), { recursive: true, mode: 0o700 });
    // prima un file a parte, poi il nome giusto: se l'hub si spegne a metà la pagina vecchia resta intera
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, md, { mode: 0o600 });
    renameSync(tmp, f);
    const hash = hashOf(md);
    this.db.query("INSERT INTO diary_sync (date, hash, client) VALUES (?1, ?2, ?3) ON CONFLICT(date) DO UPDATE SET hash = ?2, client = ?3").run(page.date, hash, client);
    return { hash, mtime: statSync(f).mtimeMs };
  }

  sync(client: string, push: unknown[], want: unknown[], now = new Date()): DiarySync {
    if (!CLIENT.test(client)) throw new BadRequest("client non valido");
    if (push.length > MAX_PUSH) throw new BadRequest(`al massimo ${MAX_PUSH} pagine per volta`);
    if (want.length > MAX_WANT) throw new BadRequest(`al massimo ${MAX_WANT} pagine per volta`);
    const res: DiarySync = { index: {}, pages: [], written: [], conflicts: [], rejected: [] };
    const sent = new Set<string>();

    for (const raw of push) {
      let p: Push;
      try {
        p = checkPush(raw);
      } catch (e) {
        res.rejected.push({ date: String((raw as { date?: unknown })?.date ?? ""), error: (e as Error).message });
        continue;
      }
      const cur = this.read(p.date);
      const own = this.db.query("SELECT hash, client FROM diary_sync WHERE date = ?").get(p.date) as { hash: string; client: string } | null;
      const clean = !cur || cur.hash === p.base || (own?.hash === cur.hash && own.client === client);
      if (clean) {
        res.written.push({ date: p.date, ...this.write({ date: p.date, text: p.text, mood: p.mood, tags: p.tags, extra: cur?.extra ?? [] }, client) });
        continue;
      }
      const { page, conflict } = mergePages(cur, p, `Scritto in Cell alle ${hhmm(now)}, mentre la pagina cambiava anche sul Mac: tengo tutte e due le versioni.`);
      if (formatPage(page) !== formatPage(cur)) this.write(page, client);
      const after = this.read(p.date);
      if (after) {
        res.pages.push(after);
        sent.add(p.date);
      } else res.written.push({ date: p.date, hash: null, mtime: null });
      if (conflict) res.conflicts.push(p.date);
    }

    for (const d of want) {
      if (!validDate(d) || sent.has(d)) continue;
      const page = this.read(d);
      if (page) {
        res.pages.push(page);
        sent.add(d);
      }
    }
    res.index = this.index();
    return res;
  }
}

let store: DiaryStore | null = null;

/** Il diario vero, accanto all'agenda (cartella 0700, pagine 0600). */
export function diary(): DiaryStore {
  if (store) return store;
  const dir = join(AGENDA_DIR, "diario");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  store = new DiaryStore(dir, agenda().db);
  return store;
}

export function diarySync(b: Record<string, unknown>): DiarySync {
  if (b.push != null && !Array.isArray(b.push)) throw new BadRequest("push deve essere una lista");
  if (b.want != null && !Array.isArray(b.want)) throw new BadRequest("want deve essere una lista");
  return diary().sync(String(b.client ?? ""), (b.push as unknown[]) ?? [], (b.want as unknown[]) ?? []);
}

// ------------------------------------------------------------------ il lavoro degli agenti di un giorno

type Prev = { projectId?: string; projectTitle?: string; displayTitle?: string; title?: string; closedAt?: string; lastActiveAt?: string };

/** Le sessioni toccate quel giorno (create o usate) e i commit, progetto per progetto. */
export async function dayWork(date: unknown): Promise<DayWork> {
  if (!validDate(date)) throw new BadRequest("data non valida");
  const start = new Date(`${date}T00:00:00`).getTime();
  const end = new Date(`${addDays(date, 1)}T00:00:00`).getTime();
  const inDay = (iso: string | undefined) => {
    const t = Date.parse(iso ?? "");
    return t >= start && t < end;
  };
  const inv = await inventory();
  const names = new Map(inv.projects.map((p) => [p.id, p.name]));
  const work = new Map<string, { name: string; sessions: Set<string>; commits: Map<string, string> }>();
  const of = (id: string, name?: string) => {
    let w = work.get(id);
    if (!w) work.set(id, (w = { name: name || names.get(id) || id, sessions: new Set(), commits: new Map() }));
    return w;
  };

  for (const s of inv.sessions) {
    if (s.kind === "terminal" || !s.title) continue;
    if (inDay(s.lastAt) || inDay(s.createdAt)) of(s.projectId).sessions.add(s.title);
  }
  // le sessioni chiuse: la lista va dalla più recente, ci si ferma appena si passa a prima di quel giorno
  try {
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const r = await cliJson<{ results?: Prev[]; cursor?: string }>(["previous-sessions", "--limit", "100", "--json", ...(cursor ? ["--cursor", cursor] : [])], 20_000);
      const rows = r.results ?? [];
      for (const p of rows) {
        const title = (p.displayTitle || p.title || "").replace(/^∗\s*/, "");
        if (p.projectId && title && (inDay(p.lastActiveAt) || inDay(p.closedAt))) of(p.projectId, p.projectTitle).sessions.add(title);
      }
      const oldest = Math.min(...rows.map((p) => Date.parse(p.closedAt ?? p.lastActiveAt ?? "") || Infinity));
      if (!r.cursor || !rows.length || oldest < start) break;
      cursor = r.cursor;
    }
  } catch {
    // una Ghostex senza previous-sessions: bastano le sessioni aperte
  }

  const seen = new Set<string>();
  await Promise.all(
    inv.projects
      .filter((p) => p.path && !seen.has(p.path) && seen.add(p.path))
      .map(async (p) => {
        try {
          const out = await run(
            [...GIT, "-C", p.path, "log", "--branches", "--no-merges", "--reverse", `--since=${new Date(start).toISOString()}`, `--until=${new Date(end).toISOString()}`, "--format=%h%x1f%s", "-n", "200"],
            10_000,
          );
          for (const line of out.split("\n")) {
            const [sha, subject] = line.split("\x1f");
            if (sha && subject) of(p.id, p.name).commits.set(sha, subject);
          }
        } catch {
          // non è un repository git
        }
      }),
  );

  const projects = [...work.values()]
    .filter((w) => w.sessions.size || w.commits.size)
    .map((w) => ({ name: w.name, sessions: [...w.sessions], commits: [...w.commits].map(([sha, subject]) => ({ sha, subject })) }))
    .sort((a, b) => b.commits.length + b.sessions.length - (a.commits.length + a.sessions.length));
  return { date, projects };
}
