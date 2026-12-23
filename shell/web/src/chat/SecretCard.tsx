// Un agente chiede un segreto (`ghostex secret request`): password, chiave, token.
// Il valore va dal telefono a Ghostex sul Mac, che lo mette in un file leggibile solo da te (cancellato dopo 24 ore):
// non entra nella chat né nel contesto dell'agente. Qui resta solo nel campo, e si svuota appena inviato.
// L'hub lo accetta solo su connessioni cifrate (Tailscale o cavo).
import { useEffect, useState } from "react";
import { hub } from "../hub";
import { useRunner } from "../ui";
import type { ChatDoc } from "./useChat";

type Req = ChatDoc["secretRequests"][number];

const left = (at: number | null, now: number) => {
  if (!at) return "";
  const s = Math.max(0, Math.round((at - now) / 1000));
  return s >= 60 ? `scade tra ${Math.ceil(s / 60)} min` : `scade tra ${s} s`;
};

export function SecretCard({ id, req, done }: { id: string; req: Req; done: () => void }) {
  const run = useRunner();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // uscendo dalla card il valore non resta in memoria
  useEffect(() => () => setValue(""), []);

  const answer = async (body: { decline: true } | { secret: string }, ok: string) => {
    setBusy(true);
    const sent = await run(() => hub.answerSecret(id, { requestId: req.id, ...body }), ok);
    setValue("");
    setBusy(false);
    if (sent) done();
  };

  return (
    <div className="secret-card">
      <div className="secret-head">
        <span className="secret-lock">🔒</span>
        <span className="secret-title">{req.label}</span>
        <span className="secret-left">{left(req.expiresAt, now)}</span>
      </div>
      {req.reason && <div className="secret-reason">{req.reason}</div>}
      <input
        className="field"
        type="password"
        autoComplete="new-password"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        placeholder={req.placeholder || (req.acceptsReference ? "Valore o riferimento op://…" : "Valore")}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="secret-note">Va solo a Ghostex sul Mac, in un file tuo che si cancella dopo 24 ore. Non entra nella chat.</div>
      <div className="sheet-row">
        <button className="btn" disabled={busy} onClick={() => answer({ decline: true }, "Rifiutato")}>
          Rifiuta
        </button>
        <button className="btn primary" disabled={busy || !value} onClick={() => answer({ secret: value }, "Inviato all'agente")}>
          Salva
        </button>
      </div>
    </div>
  );
}
