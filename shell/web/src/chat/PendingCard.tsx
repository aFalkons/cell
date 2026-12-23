// Domanda o permesso in attesa: si risponde da qui.
import { useState } from "react";
import { hub } from "../hub";
import { useRunner } from "../ui";
import type { Notice, Pending } from "./useChat";

function useSend(onDone: () => void) {
  const run = useRunner();
  const [busy, setBusy] = useState(false);
  const send = async (work: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    if (await run(work, ok)) onDone();
    setBusy(false);
  };
  return { busy, send };
}

/**
 * Permesso. Se il terminale mostra le righe di Claude ("Yes", "Yes, and always allow…", "No") si scelgono
 * quelle (terminalChoice); altrimenti Consenti/Nega (approval).
 */
function ApprovalCard({ id, pending, notice, onDone }: { id: string; pending: Extract<Pending, { kind: "approval" }> | null; notice: Notice | null; onDone: () => void }) {
  const { busy, send } = useSend(onDone);
  const perm = notice?.permission;
  const choices = notice?.choices ?? [];
  return (
    <div className="pending">
      <div className="pending-kicker">Chiede il permesso{perm?.source ? ` · ${perm.source}` : pending?.tool ? ` · ${pending.tool}` : ""}</div>
      {perm?.subject && <div className="pending-title">{perm.subject}</div>}
      {(perm?.content || pending?.detail) && <pre className="pending-detail">{perm?.content || pending?.detail}</pre>}
      {choices.length > 0 ? (
        <div className="options">
          {choices.map((c) => (
            <button
              key={c.index}
              className={`option${/^no\b/i.test(c.label) ? " no" : ""}`}
              disabled={busy}
              onClick={() => send(() => hub.answer(id, { kind: "terminalChoice", choiceIndex: c.index }), /^no\b/i.test(c.label) ? "Negato" : "Consentito")}
            >
              {c.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="pending-actions">
          <button className="btn danger" disabled={busy} onClick={() => send(() => hub.answer(id, { kind: "approval", allow: false }), "Negato")}>
            Nega
          </button>
          <button className="btn primary" disabled={busy} onClick={() => send(() => hub.answer(id, { kind: "approval", allow: true }), "Consentito")}>
            Consenti
          </button>
        </div>
      )}
    </div>
  );
}

function QuestionCard({ id, pending, onDone }: { id: string; pending: Extract<Pending, { kind: "question" }>; onDone: () => void }) {
  const { busy, send } = useSend(onDone);
  const questions = pending.questions;
  const [picked, setPicked] = useState<number[][]>(() => questions.map(() => []));
  const [other, setOther] = useState<string[]>(() => questions.map(() => ""));
  const toggle = (q: number, o: number, multi: boolean) =>
    setPicked((p) => p.map((sel, i) => (i !== q ? sel : multi ? (sel.includes(o) ? sel.filter((x) => x !== o) : [...sel, o]) : sel[0] === o ? [] : [o])));
  // Claude accetta il testo libero solo insieme a un'opzione scelta: serve almeno una scelta per domanda
  const ready = picked.every((sel) => sel.length > 0);
  return (
    <div className="pending">
      <div className="pending-kicker">{questions.length > 1 ? `${questions.length} domande` : "Ti chiede"}</div>
      {questions.map((q, qi) => (
        <div key={qi} className="question">
          <div className="pending-title">{q.question}</div>
          {q.multiSelect && <div className="pending-hint">puoi sceglierne più di una</div>}
          <div className="options">
            {q.options.map((o, oi) => (
              <button key={oi} className={`option${picked[qi]?.includes(oi) ? " on" : ""}`} onClick={() => toggle(qi, oi, q.multiSelect)}>
                <span>{o.label}</span>
                {o.description && o.description !== o.label && <small>{o.description}</small>}
              </button>
            ))}
          </div>
          <input
            className="field note"
            placeholder="Aggiungi una nota (facoltativa)"
            value={other[qi]}
            onChange={(e) => setOther((v) => v.map((x, i) => (i === qi ? e.target.value : x)))}
          />
        </div>
      ))}
      <div className="pending-actions">
        <button
          className="btn primary"
          disabled={busy || !ready}
          onClick={() =>
            send(
              () => hub.answer(id, { kind: "question", selections: picked.map((indices, i) => ({ indices, other: other[i].trim() })) }),
              "Risposta inviata",
            )
          }
        >
          Rispondi
        </button>
      </div>
    </div>
  );
}

/** Domanda scritta nella risposta. Una sola con le scelte in riga parte al tocco, come su Ghostex; le altre si inviano insieme. */
function FormCard({ id, pending, onDone }: { id: string; pending: Extract<Pending, { kind: "form" }>; onDone: () => void }) {
  const { busy, send } = useSend(onDone);
  const { questions, inline } = pending;
  const [picked, setPicked] = useState<number[][]>(() => questions.map((q) => q.picked));
  const [other, setOther] = useState<string[]>(() => questions.map(() => ""));
  const answer = (selections: { indices?: number[]; other?: string }[], ok: string) => send(() => hub.answer(id, { kind: "form", id: pending.id, selections }), ok);
  const tap = (qi: number, oi: number) => {
    if (inline) return void answer([{ indices: [oi] }], "Risposta inviata");
    const multi = questions[qi].multiple;
    setPicked((p) => p.map((sel, i) => (i !== qi ? sel : sel.includes(oi) ? sel.filter((x) => x !== oi) : multi ? [...sel, oi] : [oi])));
  };
  const ready = questions.some((_, i) => picked[i].length > 0 || other[i].trim());
  return (
    <div className="pending">
      <div className="pending-kicker">{questions.length > 1 ? `${pending.title} · ${questions.length} domande` : "Ti chiede"}</div>
      {questions.map((q, qi) => (
        <div key={q.key} className="question">
          <div className="pending-title">{q.title}</div>
          {q.detail && <div className="pending-hint">{q.detail}</div>}
          {q.multiple && <div className="pending-hint">puoi sceglierne più di una</div>}
          {q.choices.length > 0 && (
            <div className="options">
              {q.choices.map((o, oi) => (
                <button key={oi} className={`option${picked[qi].includes(oi) ? " on" : ""}`} disabled={busy} aria-pressed={inline ? undefined : picked[qi].includes(oi)} onClick={() => tap(qi, oi)}>
                  <span>
                    {o.label}
                    {o.recommended && <em className="option-tip">consigliata</em>}
                  </span>
                  {o.detail && <small>{o.detail}</small>}
                </button>
              ))}
            </div>
          )}
          {!inline && (
            <input
              className="field note"
              aria-label={q.text ? q.title : `Nota: ${q.title}`}
              placeholder={q.text ? q.placeholder || "Scrivi la risposta" : "Altro, o una nota (facoltativa)"}
              value={other[qi]}
              onChange={(e) => setOther((v) => v.map((x, i) => (i === qi ? e.target.value : x)))}
            />
          )}
        </div>
      ))}
      <div className="pending-actions">
        <button className="btn" disabled={busy} onClick={() => answer(questions.map(() => ({})), "Saltata")}>
          Salta
        </button>
        {!inline && (
          <button className="btn primary" disabled={busy || !ready} onClick={() => answer(picked.map((indices, i) => ({ indices, other: other[i].trim() })), "Risposta inviata")}>
            Rispondi
          </button>
        )}
      </div>
    </div>
  );
}

/** Quello che aspetta una risposta: domanda, permesso (con le righe del terminale se ci sono), o un avviso con scelte. */
export function PendingCard({ id, pending, notice, onDone }: { id: string; pending: Pending | null; notice: Notice | null; onDone: () => void }) {
  if (pending?.kind === "question") return <QuestionCard id={id} pending={pending} onDone={onDone} />;
  if (pending?.kind === "form" && !notice?.choices.length) return <FormCard id={id} pending={pending} onDone={onDone} />;
  if (pending?.kind === "approval" || notice?.choices.length) {
    return <ApprovalCard id={id} pending={pending?.kind === "approval" ? pending : null} notice={notice} onDone={onDone} />;
  }
  return null;
}

/**
 * Dopo un aggiornamento di Ghostex, macOS toglie Documenti, Scrivania e Download alle sessioni partite prima: per
 * ridarglieli basta addormentarle e svegliarle (l'agente riprende la sua conversazione), ma non a metà di un lavoro.
 */
function LostFolders({ id, working }: { id: string; working: boolean }) {
  const { busy, send } = useSend(() => {});
  return (
    <div className="banner notice">
      <b>Non apre più Documenti, Scrivania e Download</b>
      <div>È partita prima dell'aggiornamento di Ghostex. Se la riavvii li riapre, e riprende da dov'era.</div>
      <button className="btn" disabled={busy || working} onClick={() => send(() => hub.action(id, "restart"), "Riavviata")}>
        {working ? "Riavvia quando ha finito" : busy ? "Riavvio…" : "Riavvia"}
      </button>
    </div>
  );
}

/** Avviso del terminale senza scelte (pausa, consegna fallita…): un banner in cima. */
export function NoticeBanner({ id, notice, working }: { id: string; notice: Notice; working: boolean }) {
  if (notice.kind === "folderAccessLost") return <LostFolders id={id} working={working} />;
  return (
    <div className="banner notice">
      <b>{notice.title}</b>
      {notice.detail && <div>{notice.detail.slice(0, 400)}</div>}
    </div>
  );
}
