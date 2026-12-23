// File fissati in home: dalla pagina File di un progetto fissi un file e lo ritrovi in home, sotto il suo progetto,
// accanto alle sessioni; un tocco e si apre. Stanno nel localStorage della pagina (sono comodità di questo telefono).
import { useSyncExternalStore } from "react";

export type Pin = { projectId: string; path: string; at: number };

const KEY = "cell.pins.v1";

function read(): Pin[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((p): p is Pin => typeof p?.projectId === "string" && typeof p?.path === "string") : [];
  } catch {
    return [];
  }
}

let list: Pin[] = read();
const subs = new Set<() => void>();

function write(next: Pin[]) {
  list = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // pieno o bloccato: restano finché la pagina è aperta
  }
  for (const fn of subs) fn();
}

export const pins = {
  has: (projectId: string, path: string) => list.some((p) => p.projectId === projectId && p.path === path),
  /** Fissa o toglie; restituisce true se adesso è fissato. */
  toggle(projectId: string, path: string): boolean {
    if (pins.has(projectId, path)) {
      write(list.filter((p) => !(p.projectId === projectId && p.path === path)));
      return false;
    }
    write([...list, { projectId, path, at: Date.now() }]);
    return true;
  },
  remove: (projectId: string, path: string) => write(list.filter((p) => !(p.projectId === projectId && p.path === path))),
};

/** Tutti i file fissati, nell'ordine in cui li hai fissati. */
export function usePins(): Pin[] {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => list,
  );
}
