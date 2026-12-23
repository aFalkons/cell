// Ricerca in tutta la conversazione della sessione (anche i messaggi non ancora caricati nella chat).
// Testo semplice, senza distinzione di maiuscole; `a|b` cerca l'una o l'altra parola.
import { useEffect, useState, type ReactNode } from "react";
import { hub, type ChatSearchResult } from "../hub";
import { Sheet, useToast } from "../ui";
import { copyText } from "./copy";
import { sendToComposer } from "./draft";

const when = (ms: number | null) =>
  ms == null ? "" : new Date(ms).toLocaleString("it-IT", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Evidenzia le parole cercate (tutte le alternative separate da |). */
function Marked({ text, query }: { text: string; query: string }) {
  const words = query
    .split("|")
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()[\]\\]/g, "\\$&"));
  if (!words.length) return <>{text}</>;
  const re = new RegExp(`(${words.join("|")})`, "gi");
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push(<mark key={m.index}>{m[0]}</mark>);
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

/** Il pezzo di testo intorno alla prima parola trovata, per la riga dei risultati. */
function around(text: string, query: string, span = 90) {
  const words = query.toLowerCase().split("|").map((w) => w.trim()).filter(Boolean);
  const lower = text.toLowerCase();
  const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0), text.length);
  const start = Math.max(0, at - span / 3);
  return (start > 0 ? "…" : "") + text.slice(start, start + span * 2).replace(/\s+/g, " ");
}

export function ChatSearch({ id, close }: { id: string; close: () => void }) {
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [data, setData] = useState<ChatSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<ChatSearchResult["results"][number] | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setData(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      setLoading(true);
      setError(null);
      hub
        .searchChat(id, q)
        .then((r) => alive && setData(r), (e) => alive && setError((e as Error).message))
        .finally(() => alive && setLoading(false));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [id, query]);

  if (open)
    return (
      <Sheet title={open.role === "user" ? "Il tuo messaggio" : "Risposta"} onClose={close}>
        <div className="sheet-detail">
          <button className="link" onClick={() => setOpen(null)}>
            ‹ Risultati
          </button>{" "}
          · {when(open.at)}
        </div>
        <div className="prompt-full">
          <Marked text={open.text} query={query} />
        </div>
        <div className="sheet-row">
          <button className="btn" onClick={() => copyText(open.text) && toast("Copiato")}>
            Copia
          </button>
          {open.role === "user" && (
            <button className="btn" onClick={() => (sendToComposer(id, open.text, "replace"), close())}>
              Metti nel composer
            </button>
          )}
        </div>
      </Sheet>
    );

  return (
    <Sheet title="Cerca nella chat" onClose={close}>
      <input className="field" autoFocus placeholder="Parole da cercare (a|b per l'una o l'altra)" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="sheet-detail">{loading ? "Cerco…" : data ? `${data.matches} risultati${data.total ? ` su ${data.total} messaggi` : ""}` : "Cerca in tutta la conversazione, anche nei messaggi vecchi."}</div>
      {error && <div className="banner">{error}</div>}
      <div className="pick-list">
        {data?.results.map((r) => (
          <button key={r.id} className="pick" onClick={() => setOpen(r)}>
            <span className="pick-hint">
              {r.role === "user" ? "Tu" : "Agente"} · {when(r.at)}
            </span>
            <span className="search-hit">
              <Marked text={around(r.text, query)} query={query} />
            </span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
