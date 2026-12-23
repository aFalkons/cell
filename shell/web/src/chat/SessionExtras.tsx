// "Riassunto" (Catch me up) e "Nota" della sessione. Sono funzioni di Ghostex che sul Mac possono essere spente:
// in quel caso si dice quale impostazione le accende e c'è un pulsante "Accendi" (lo decide chi tocca, non l'app).
import { useEffect, useState } from "react";
import { hub, useInventory, type ExportResult, type Off } from "../hub";
import { Sheet, useRunner, useToast } from "../ui";
import { copyText } from "./copy";
import { Markdown } from "./Markdown";

function OffBox({ off, enabled }: { off: Off; enabled: () => void }) {
  const run = useRunner();
  return (
    <>
      <div className="banner">{off.message}</div>
      <div className="sheet-row">
        <button className="btn primary" onClick={() => run(async () => (await hub.setSetting(off.setting.key, off.setting.value), enabled()), "Acceso sul Mac")}>
          Accendi
        </button>
      </div>
    </>
  );
}

export function CatchUpSheet({ id, close }: { id: string; close: () => void }) {
  const toast = useToast();
  const [state, setState] = useState<{ text: string } | Off | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = (refresh = false) => {
    setState(null);
    setError(null);
    hub.catchUp(id, refresh).then(setState, (e) => setError((e as Error).message));
  };
  useEffect(() => load(), [id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Sheet title="Riassunto della sessione" onClose={close}>
      {!state && !error && <p className="empty">Leggo la sessione… (un modello piccolo riassume gli ultimi messaggi)</p>}
      {error && <div className="banner">{error}</div>}
      {state && "off" in state && <OffBox off={state} enabled={() => load()} />}
      {state && "text" in state && (
        <>
          <div className="catchup">
            <Markdown text={state.text} onCopied={() => toast("Copiato")} />
          </div>
          <div className="sheet-row">
            <button className="btn" onClick={() => load(true)}>
              Aggiorna
            </button>
            <button className="btn" onClick={() => copyText(state.text) && toast("Copiato")}>
              Copia
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

export function NoteSheet({ id, close }: { id: string; close: () => void }) {
  const run = useRunner();
  const [state, setState] = useState<{ note: string } | Off | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    hub.note(id).then(
      (r) => {
        setState(r);
        if ("note" in r) setDraft(r.note);
      },
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    load();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (note: string, ok: string) => run(async () => (await hub.saveNote(id, note), setState({ note }), setDraft(note)), ok);

  return (
    <Sheet title="Nota della sessione" onClose={close}>
      {!state && !error && <p className="empty">Carico…</p>}
      {error && <div className="banner">{error}</div>}
      {state && "off" in state && <OffBox off={state} enabled={load} />}
      {state && "note" in state && (
        <>
          <div className="sheet-detail">Un promemoria legato alla conversazione dell'agente. Resta anche se spegni le note sul Mac.</div>
          <textarea className="field" rows={5} value={draft} placeholder="Scrivi una nota…" onChange={(e) => setDraft(e.target.value)} />
          <div className="sheet-row">
            {state.note && (
              <button className="btn" onClick={() => save("", "Nota cancellata")}>
                Cancella
              </button>
            )}
            <button className="btn primary" disabled={draft === state.note} onClick={() => save(draft, "Nota salvata")}>
              Salva
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

/** Export della conversazione in Markdown, da leggere, copiare o passare a un agente nuovo (testo pronto, non inviato). */
export function ExportSheet({ id, close }: { id: string; close: () => void }) {
  const toast = useToast();
  const run = useRunner();
  const { inv } = useInventory();
  const [turns, setTurns] = useState<{ turns: number; lastTurnsBytes: number[] } | null>(null);
  const [last, setLast] = useState<number | null>(10);
  const [inc, setInc] = useState({ commands: false, patches: false, reasoning: false });
  const [result, setResult] = useState<ExportResult | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    hub.exportTurns(id, inc).then(setTurns, () => setTurns(null));
  }, [id, inc]);
  const kb = (n?: number) => (n == null ? "" : n < 1024 ? `${n} B` : `${Math.round(n / 1024)} KB`);
  const size = turns ? (last && last < turns.turns ? turns.lastTurnsBytes[last - 1] : turns.lastTurnsBytes[turns.turns - 1]) : undefined;
  const doExport = async () => {
    setBusy(true);
    await run(async () => setResult(await hub.exportChat(id, { ...inc, lastTurns: last && turns && last < turns.turns ? last : null })));
    setBusy(false);
  };
  const agents = [...(inv?.agents ?? [])].sort((a, b) => Number(b.id === "claude") - Number(a.id === "claude") || Number(b.id === "codex") - Number(a.id === "codex")).slice(0, 6);

  if (result)
    return (
      <Sheet title="Conversazione esportata" onClose={close}>
        <div className="sheet-detail">
          {result.display} · {kb(result.bytes)}
          {result.keptTurns != null && result.turns != null ? ` · ${result.keptTurns} di ${result.turns} turni` : ""}
        </div>
        {result.text ? (
          <div className="catchup">
            <Markdown text={result.text} onCopied={() => toast("Copiato")} />
          </div>
        ) : (
          <p className="empty">File troppo grande per l'anteprima.</p>
        )}
        <div className="sheet-row">
          <button className="btn" onClick={() => copyText(result.display) && toast("Percorso copiato")}>
            Copia percorso
          </button>
          {result.text && (
            <button className="btn" onClick={() => copyText(result.text!) && toast("Copiato")}>
              Copia testo
            </button>
          )}
        </div>
        <div className="sheet-label">Passa a un agente nuovo (il testo resta da inviare)</div>
        <div className="chips wrap">
          {agents.map((a) => (
            <button
              key={a.id}
              className="chip"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                if (await run(() => hub.handoff(id, result.path, a.id), `${a.name}: sessione nuova pronta nel progetto`)) close();
                setBusy(false);
              }}
            >
              {a.name}
            </button>
          ))}
        </div>
      </Sheet>
    );

  return (
    <Sheet title="Esporta la conversazione" onClose={close}>
      <div className="sheet-detail">{turns ? `${turns.turns} turni in tutto` : "Conto i turni…"}</div>
      <div className="sheet-label">Quanti turni</div>
      <div className="chips wrap">
        {[3, 10, 30].map((n) => (
          <button key={n} className={`chip${last === n ? " on" : ""}`} onClick={() => setLast(n)} disabled={!!turns && n >= turns.turns}>
            Ultimi {n}
          </button>
        ))}
        <button className={`chip${last == null ? " on" : ""}`} onClick={() => setLast(null)}>
          Tutti
        </button>
      </div>
      <div className="sheet-label">Includi</div>
      {(
        [
          ["commands", "Comandi eseguiti"],
          ["patches", "Modifiche ai file"],
          ["reasoning", "Ragionamento"],
        ] as const
      ).map(([k, label]) => (
        <label key={k} className="check">
          <input type="checkbox" checked={inc[k]} onChange={(e) => setInc({ ...inc, [k]: e.target.checked })} /> {label}
        </label>
      ))}
      <div className="sheet-row">
        <button className="btn primary" disabled={busy} onClick={doExport}>
          {busy ? "Esporto…" : `Esporta${size ? ` (${kb(size)})` : ""}`}
        </button>
      </div>
    </Sheet>
  );
}
