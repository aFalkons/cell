// Il popup `/` e `@` sopra il composer: comandi e skill della sessione, file del progetto (hub/suggest.ts).
// Si apre quando la parola sotto il cursore comincia con `/` o `@`; toccare una riga la sostituisce
// senza chiudere la tastiera. Tab (anche quello di HeliBoard) sceglie la prima riga, Esc chiude.
import { Fragment, useEffect, useState } from "react";
import { hub, type Suggestion } from "../hub";

export type Trigger = { kind: "slash" | "file"; query: string; start: number; end: number };

/** La parola sotto il cursore, se è un `/comando` o un `@file`. */
export function findTrigger(text: string, caret: number): Trigger | null {
  let start = caret;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  let end = caret;
  while (end < text.length && !/\s/.test(text[end])) end++;
  const word = text.slice(start, end);
  if (word.startsWith("@")) return { kind: "file", query: word.slice(1), start, end };
  // "/comp" sì, "/Users/me" no: un percorso non è un comando
  if (word.startsWith("/") && !word.slice(1).includes("/")) return { kind: "slash", query: word.slice(1), start, end };
  return null;
}

/** Testo e cursore dopo aver scelto una riga. Una cartella resta aperta per scendere dentro. */
export function applySuggestion(text: string, t: Trigger, s: Suggestion): { text: string; caret: number } {
  const open = s.insert.endsWith("/");
  const rest = text.slice(t.end);
  const insert = open || rest.startsWith(" ") ? s.insert : `${s.insert} `;
  return { text: text.slice(0, t.start) + insert + rest, caret: t.start + insert.length };
}

// La lista `/` è piccola e cambia di rado: una volta per sessione, poi si filtra qui
const slashLists = new Map<string, Promise<Suggestion[]>>();

function slashList(id: string): Promise<Suggestion[]> {
  let p = slashLists.get(id);
  if (!p) {
    p = hub.suggest(id, "slash").then((r) => r.items);
    p.catch(() => slashLists.delete(id));
    slashLists.set(id, p);
  }
  return p;
}

function filterSlash(all: Suggestion[], query: string): Suggestion[] {
  if (!query) return all;
  const q = query.toLowerCase();
  const groups = [...new Set(all.map((s) => s.section))];
  const ranked: [number, number, number, Suggestion][] = [];
  all.forEach((s, i) => {
    const name = s.label.toLowerCase().replace(/^[/$]/, "");
    const inDetail = q.length >= 3 && !!s.detail?.toLowerCase().includes(q); // con 2 lettere trova di tutto
    const rank = name.startsWith(q) ? 0 : name.includes(q) ? 1 : inDetail ? 2 : -1;
    if (rank >= 0) ranked.push([groups.indexOf(s.section), rank, i, s]);
  });
  ranked.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return ranked.slice(0, 60).map((r) => r[3]);
}

export function useSuggestions(id: string, trigger: Trigger | null) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kind = trigger?.kind;
  const query = trigger?.query ?? "";

  useEffect(() => {
    if (!kind) {
      setItems([]);
      setError(null);
      return;
    }
    let alive = true;
    // i file si cercano sul Mac: si aspetta un attimo che si smetta di scrivere
    const timer = setTimeout(
      async () => {
        setLoading(true);
        try {
          const list = kind === "slash" ? filterSlash(await slashList(id), query) : (await hub.suggest(id, "file", query)).items;
          if (alive) {
            setItems(list);
            setError(null);
          }
        } catch (e) {
          if (alive) {
            setItems([]);
            setError(kind === "file" ? "Non riesco a leggere i file del progetto" : "Non riesco a leggere i comandi della sessione");
            console.warn("suggest", e);
          }
        } finally {
          if (alive) setLoading(false);
        }
      },
      kind === "file" ? 120 : 0,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [id, kind, query]);

  return { items, loading, error };
}

export function SuggestPopup({
  kind,
  items,
  loading,
  error,
  onPick,
}: {
  kind: Trigger["kind"];
  items: Suggestion[];
  loading: boolean;
  error: string | null;
  onPick: (s: Suggestion) => void;
}) {
  const empty = !items.length;
  if (empty && !loading && !error && kind === "slash") return null; // "/qualcosa" che non è un comando: niente popup
  return (
    <div className="suggest" role="listbox">
      {kind === "file" && <div className="suggest-head">File del progetto</div>}
      {empty && (loading || error || kind === "file") && (
        <div className="suggest-status">{loading ? "Cerco…" : (error ?? "Nessun file trovato")}</div>
      )}
      {items.map((s, i) => (
        <Fragment key={s.insert}>
          {s.section && s.section !== items[i - 1]?.section && <div className="suggest-head">{s.section}</div>}
          <button
            className="suggest-row"
            role="option"
            // il campo resta in primo piano: la tastiera non si chiude
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(s)}
          >
            <span className="suggest-label">{s.label}</span>
            {s.detail && <span className="suggest-detail">{s.detail}</span>}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
