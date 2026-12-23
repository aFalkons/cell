// La copia del diario sul telefono e la sincronizzazione con l'hub (hub/diary.ts).
//
// Si scrive prima qui, a ogni lettera, e dopo un secondo di pausa la pagina parte verso il Mac. Ogni pagina ha la
// sua chiave nel localStorage, così una lettera non riscrive tutto il diario. Se il Mac non risponde, le pagine
// restano in coda e partono appena torna. Se intanto la stessa pagina è cambiata anche sul Mac, l'hub tiene tutte
// e due le versioni e qui si segnala (conflicts).
// Tappa 3: la copia passa nella parte nativa di Cell, come quella dell'agenda.
import { useSyncExternalStore } from "react";
import { newId } from "./core";
import { emptyPage, isEmpty, mergePages, type Page } from "./diaryFormat";
import type { SyncState } from "./store";

export type LocalPage = Page & {
  /** la versione del Mac da cui parte questa copia (null = mai vista sul Mac) */
  base: string | null;
  /** l'ora dell'ultima modifica sul Mac, per capire se è cambiata */
  mtime: number | null;
  updated: number;
};
type HubPage = Page & { hash: string; mtime: number };
type Response = {
  index?: Record<string, number>;
  pages?: HubPage[];
  written?: { date: string; hash: string | null; mtime: number | null }[];
  conflicts?: string[];
  rejected?: { date: string; error: string }[];
  error?: string;
};
type Meta = { client: string; pending: string[]; conflicts: string[] };

const PAGE = "cell.diary.p.";
const META = "cell.diary.meta";
const PUSH_AFTER = 1000;
const RETRY = 15_000;

const fromHub = (p: HubPage): LocalPage => ({ date: p.date, mood: p.mood, tags: p.tags, text: p.text, extra: p.extra, base: p.hash, mtime: p.mtime, updated: p.mtime });

class DiaryStore {
  readonly pages = new Map<string, LocalPage>();
  private pending = new Set<string>();
  /** pagine unite dopo un conflitto: lo si dice finché non lo hai visto */
  readonly conflicts = new Set<string>();
  private client: string = newId();
  /** le pagine che ci sono sul Mac, dall'ultima sincronizzazione (null = non ancora) */
  private index: Record<string, number> | null = null;
  state: SyncState = { status: "ok", error: null, lastSync: null };
  version = 0;
  private subs = new Set<() => void>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    try {
      const meta = JSON.parse(localStorage.getItem(META) ?? "null") as Meta | null;
      if (meta) {
        this.client = meta.client;
        this.pending = new Set(meta.pending);
        for (const d of meta.conflicts) this.conflicts.add(d);
      }
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k?.startsWith(PAGE)) continue;
        const p = JSON.parse(localStorage.getItem(k) ?? "null") as LocalPage | null;
        if (p?.date) this.pages.set(p.date, p);
      }
    } catch {
      // niente copia (finestra privata, dati cancellati): si riparte dal Mac
    }
  }

  private persistMeta() {
    try {
      localStorage.setItem(META, JSON.stringify({ client: this.client, pending: [...this.pending], conflicts: [...this.conflicts] } satisfies Meta));
    } catch {
      // pieno o bloccato: la coda resta in memoria finché la pagina è aperta
    }
  }
  private persistPage(date: string) {
    try {
      const p = this.pages.get(date);
      if (p) localStorage.setItem(PAGE + date, JSON.stringify(p));
      else localStorage.removeItem(PAGE + date);
    } catch {
      // come sopra
    }
  }

  private emit() {
    this.version++;
    for (const fn of this.subs) fn();
  }

  subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  };

  get(date: string): LocalPage | undefined {
    return this.pages.get(date);
  }

  isPending(date: string) {
    return this.pending.has(date);
  }
  get pendingCount() {
    return this.pending.size;
  }
  /** true quando si sa quali pagine ci sono sul Mac (per dire "un anno fa non c'è" con sicurezza). */
  get known() {
    return this.index != null;
  }

  /** Scrive subito qui; verso il Mac dopo un secondo senza modifiche. */
  save(date: string, patch: Partial<Pick<Page, "text" | "mood" | "tags">>) {
    const cur = this.pages.get(date) ?? { ...emptyPage(date), base: null, mtime: null, updated: 0 };
    this.pages.set(date, { ...cur, ...patch, updated: Date.now() });
    this.pending.add(date);
    this.persistPage(date);
    this.persistMeta();
    this.emit();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), PUSH_AFTER);
  }

  /** Manda subito quello che aspetta (uscendo dalla pagina, o quando Cell va in secondo piano). */
  flush() {
    if (!this.pending.size) return;
    clearTimeout(this.timer);
    void this.sync();
  }

  seenConflict(date: string) {
    if (!this.conflicts.delete(date)) return;
    this.persistMeta();
    this.emit();
  }

  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      let rounds = 0;
      do {
        this.again = false;
        const sent = new Map([...this.pending].flatMap((d) => (this.pages.has(d) ? [[d, this.pages.get(d)!] as const] : [])));
        const want = this.index ? this.wanted(this.index) : [];
        this.state = { ...this.state, status: "syncing" };
        this.emit();
        try {
          const r = await fetch("/api/diary/sync", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ client: this.client, push: [...sent.values()].map(({ date, text, mood, tags, base }) => ({ date, text, mood, tags, base })), want }),
          });
          const res = (await r.json().catch(() => ({}))) as Response;
          if (!r.ok || !res.index) throw new Error(res.error ?? `l'hub ha risposto ${r.status}`);
          this.apply(res, sent);
          // la prima volta (o se qualcosa è cambiato sul Mac) serve un altro giro per prendere le pagine
          if (this.wanted(res.index).length && ++rounds < 3) this.again = true;
        } catch (e) {
          this.state = { ...this.state, status: "offline", error: e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message };
          this.emit();
          clearTimeout(this.timer);
          this.timer = setTimeout(() => void this.sync(), RETRY);
          return;
        }
        this.emit();
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Le pagine del Mac che qui mancano o sono vecchie (quelle in coda no: partono loro). */
  private wanted(index: Record<string, number>): string[] {
    return Object.entries(index)
      .filter(([d, mtime]) => !this.pending.has(d) && this.pages.get(d)?.mtime !== mtime)
      .map(([d]) => d);
  }

  private apply(res: Response, sent: Map<string, LocalPage>) {
    const changed = new Set<string>();
    // scritte così come le abbiamo mandate
    for (const w of res.written ?? []) {
      const local = this.pages.get(w.date);
      if (!local) continue;
      const same = local === sent.get(w.date);
      if (same) this.pending.delete(w.date);
      if (w.hash == null && same && isEmpty(local)) this.pages.delete(w.date);
      else this.pages.set(w.date, { ...local, base: w.hash, mtime: w.mtime });
      changed.add(w.date);
    }
    // pagine dal Mac: richieste, oppure unite dopo un conflitto
    for (const p of res.pages ?? []) {
      const local = this.pages.get(p.date);
      const mine = sent.get(p.date);
      if (mine && local !== mine && local) {
        // si è scritto ancora mentre la pagina viaggiava: si tiene anche quello, sopra la versione del Mac
        const { page } = mergePages(p, local, "Scritto in Cell mentre la pagina si univa con quella del Mac");
        this.pages.set(p.date, { ...page, base: p.hash, mtime: p.mtime, updated: Date.now() });
      } else if (mine || !this.pending.has(p.date)) {
        this.pages.set(p.date, fromHub(p));
        this.pending.delete(p.date);
      }
      changed.add(p.date);
    }
    for (const d of res.conflicts ?? []) this.conflicts.add(d);
    // tolte sul Mac: qui si lasciano andare (se non c'è niente in coda)
    const index = res.index ?? {};
    for (const [d, p] of this.pages) {
      if (index[d] != null || this.pending.has(d) || changed.has(d)) continue;
      if (p.mtime != null || isEmpty(p)) {
        this.pages.delete(d);
        changed.add(d);
      }
    }
    const bad = res.rejected ?? [];
    for (const b of bad) this.pending.delete(b.date);
    this.index = index;
    for (const d of changed) this.persistPage(d);
    this.persistMeta();
    this.state = { status: "ok", error: bad.length ? `Pagina non salvata sul Mac: ${bad[0].error}` : null, lastSync: Date.now() };
  }
}

export const diaryStore = new DiaryStore();

export function useDiary() {
  const version = useSyncExternalStore(diaryStore.subscribe, () => diaryStore.version);
  return { pages: diaryStore.pages, version, state: diaryStore.state };
}
