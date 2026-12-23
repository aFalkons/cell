// La copia dell'agenda sul telefono e la sincronizzazione con l'hub (hub/agenda.ts).
//
// Ogni modifica si scrive subito qui (la schermata non aspetta la rete) e finisce in coda; la coda parte verso il
// Mac appena risponde. Il Mac restituisce quello che è cambiato altrove; fra due versioni vince l'ultima modifica.
// Tappa 1: la copia sta nel localStorage della pagina servita dall'hub. Tappa 3: passa nella parte nativa di Cell,
// così la vedono anche la copia di riserva della pagina (che ha un altro indirizzo) e le sveglie di Android.
import { useSyncExternalStore } from "react";
import { newer, type Item } from "./core";

type Saved = { rev: number; items: Item[]; pending: string[] };
export type SyncState = { status: "ok" | "syncing" | "offline"; error: string | null; lastSync: number | null };

const KEY = "cell.agenda.v1";
const RETRY = 15_000;

class AgendaStore {
  readonly items = new Map<string, Item>();
  private rev = 0;
  private pending = new Set<string>();
  state: SyncState = { status: "ok", error: null, lastSync: null };
  /** cresce a ogni cambiamento: è lo "snapshot" per React */
  version = 0;
  private subs = new Set<() => void>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
      if (s) {
        this.rev = s.rev;
        for (const it of s.items) this.items.set(it.id, it);
        this.pending = new Set(s.pending);
      }
    } catch {
      // niente copia (finestra privata, dati cancellati): si riparte dal Mac
    }
  }

  private persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ rev: this.rev, items: [...this.items.values()], pending: [...this.pending] } satisfies Saved));
    } catch {
      // pieno o bloccato: la coda resta in memoria finché la pagina è aperta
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

  /** Salva qui e mette in coda per il Mac. */
  put(...items: Item[]) {
    for (const it of items) {
      this.items.set(it.id, it);
      this.pending.add(it.id);
    }
    this.persist();
    this.emit();
    this.later(250);
  }

  get pendingCount() {
    return this.pending.size;
  }

  private later(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), ms);
  }

  /** Manda la coda e prende le novità. Se è già in corso, ne fa un altro giro alla fine. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        const push = [...this.pending].map((id) => this.items.get(id)).filter((x): x is Item => !!x);
        this.state = { ...this.state, status: "syncing" };
        this.emit();
        try {
          const r = await fetch("/api/agenda/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ since: this.rev, push }) });
          const res = (await r.json().catch(() => ({}))) as { rev?: number; items?: Item[]; rejected?: { id: string; error: string }[]; error?: string };
          if (!r.ok || res.rev == null) throw new Error(res.error ?? `l'hub ha risposto ${r.status}`);
          // tolte dalla coda solo le voci rimaste uguali a quelle mandate (se nel frattempo cambiano, ripartono)
          for (const it of push) if (this.items.get(it.id) === it) this.pending.delete(it.id);
          for (const it of res.items ?? []) {
            if (newer(it, this.items.get(it.id))) {
              this.items.set(it.id, it);
              this.pending.delete(it.id);
            }
          }
          const bad = res.rejected ?? [];
          for (const b of bad) this.pending.delete(b.id);
          this.rev = res.rev;
          this.state = { status: "ok", error: bad.length ? `Non salvata sul Mac: ${bad[0].error}` : null, lastSync: Date.now() };
          this.persist();
        } catch (e) {
          this.state = { ...this.state, status: "offline", error: e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message };
          this.emit();
          this.later(RETRY);
          return;
        }
        this.emit();
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }
}

export const agendaStore = new AgendaStore();

/** Le voci (la Map, sempre la stessa) più `version` per ricalcolare quando cambiano. */
export function useAgenda() {
  const version = useSyncExternalStore(agendaStore.subscribe, () => agendaStore.version);
  return { items: agendaStore.items, version, state: agendaStore.state };
}
