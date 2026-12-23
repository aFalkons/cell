/**
 * Agenda: eventi, call, task, prompt e note di una persona sola.
 *
 * Le voci stanno in ~/Agenda/agenda.db (SQLite; la cartella si cambia con CELL_AGENDA_DIR, i test ne usano una loro).
 * Il telefono ne tiene una copia completa e si sincronizza con una sola chiamata:
 *   POST /api/agenda/sync { since, push: Item[] } → { rev, items: Item[], rejected }
 * `push` sono le voci cambiate sul telefono; vince l'ultima modifica (`updated`). `rev` cresce a ogni scrittura:
 * il telefono si ricorda l'ultimo visto e la volta dopo riceve solo quello che è cambiato da lì.
 * Le voci cancellate restano come lapidi (`deleted`), così ogni copia lo viene a sapere.
 *
 * Il calcolo (ripetizioni, controlli) è lo stesso del telefono: shell/web/src/agenda/core.ts.
 */

// Bun 1.3 non ha ancora Temporal (arriva con Bun 1.4); il polyfill si installa solo se manca.
import "../shell/web/node_modules/temporal-polyfill/global.js";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { newer, sanitize, type Item } from "../shell/web/src/agenda/core.ts";
import { BadRequest } from "./gx.ts";

export const AGENDA_DIR = process.env.CELL_AGENDA_DIR ?? join(homedir(), "Agenda");
const MAX_PUSH = 2000;
/** Un orologio del telefono avanti nel futuro non deve far vincere per sempre le sue modifiche. */
const MAX_SKEW = 60_000;

export type SyncResult = { rev: number; items: Item[]; rejected: { id: string; error: string }[] };
type Listener = (rev: number) => void;

export class AgendaStore {
  readonly db: Database;
  private listeners = new Set<Listener>();

  constructor(file: string) {
    this.db = new Database(file, { create: true });
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL, rev INTEGER NOT NULL)");
    this.db.run("CREATE INDEX IF NOT EXISTS items_rev ON items(rev)");
  }

  rev(): number {
    return (this.db.query("SELECT MAX(rev) AS r FROM items").get() as { r: number | null }).r ?? 0;
  }

  get(id: string): Item | undefined {
    const row = this.db.query("SELECT data FROM items WHERE id = ?").get(id) as { data: string } | null;
    return row ? (JSON.parse(row.data) as Item) : undefined;
  }

  /** Tutte le voci vive (senza lapidi). */
  all(): Item[] {
    return (this.db.query("SELECT data FROM items").all() as { data: string }[]).map((r) => JSON.parse(r.data) as Item).filter((it) => !it.deleted);
  }

  /** Scrive le voci più nuove di quelle che ha, poi restituisce quello che è cambiato dopo `since`. */
  sync(since: number, push: unknown[], now = Date.now()): SyncResult {
    if (push.length > MAX_PUSH) throw new BadRequest(`al massimo ${MAX_PUSH} voci per volta`);
    const rejected: SyncResult["rejected"] = [];
    const upsert = this.db.query("INSERT INTO items (id, data, updated, rev) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET data = ?2, updated = ?3, rev = ?4");
    let wrote = false;
    this.db.transaction(() => {
      let rev = this.rev();
      for (const raw of push) {
        let it: Item;
        try {
          it = sanitize(raw);
        } catch (e) {
          rejected.push({ id: String((raw as { id?: unknown })?.id ?? ""), error: (e as Error).message });
          continue;
        }
        if (it.updated > now + MAX_SKEW) it.updated = now;
        if (!newer(it, this.get(it.id))) continue;
        upsert.run(it.id, JSON.stringify(it), it.updated, ++rev);
        wrote = true;
      }
    })();
    const rows = this.db.query("SELECT data FROM items WHERE rev > ? ORDER BY rev").all(Math.max(0, since)) as { data: string }[];
    const rev = this.rev();
    if (wrote) for (const fn of this.listeners) fn(rev);
    return { rev, items: rows.map((r) => JSON.parse(r.data) as Item), rejected };
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

let store: AgendaStore | null = null;

/** L'agenda vera, aperta alla prima richiesta (cartella 0700, database 0600). */
export function agenda(): AgendaStore {
  if (store) return store;
  mkdirSync(AGENDA_DIR, { recursive: true, mode: 0o700 });
  const file = join(AGENDA_DIR, "agenda.db");
  const fresh = !existsSync(file);
  store = new AgendaStore(file);
  if (fresh) chmodSync(file, 0o600);
  return store;
}

export function syncRequest(b: Record<string, unknown>): SyncResult {
  const since = Number(b.since ?? 0);
  if (!Number.isFinite(since) || since < 0) throw new BadRequest("since non valido");
  if (b.push != null && !Array.isArray(b.push)) throw new BadRequest("push deve essere una lista");
  return agenda().sync(since, (b.push as unknown[]) ?? []);
}
