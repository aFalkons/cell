// Testo da mettere nel composer di una sessione senza inviarlo: "Metti nel composer", "Cita nella risposta",
// i prompt salvati e il link #/s/<id>?draft=<testo> (es. "Menziona in una sessione" da File).
// Se il composer è già aperto arriva subito (evento cell:draft), altrimenti lo prende appena si monta.

/** type: Parla lo scrive davanti a te, poi lo manda l'hub (draftSent) o lo lascia lì (draftUnsent) */
export type DraftMode = "insert" | "replace" | "type";

const pending = new Map<string, { text: string; mode: DraftMode }>();

export function sendToComposer(sessionId: string, text: string, mode: DraftMode = "insert") {
  pending.set(sessionId, { text, mode });
  window.dispatchEvent(new CustomEvent("cell:draft", { detail: sessionId }));
}

/** L'hub ha mandato il testo scritto da Parla: il composer si svuota. */
export const draftSent = (sessionId: string) => window.dispatchEvent(new CustomEvent("cell:draft-sent", { detail: sessionId }));
/** Non è partito («no, aspetta»): il testo resta nel composer, da cambiare o mandare a mano. */
export const draftUnsent = (sessionId: string) => window.dispatchEvent(new CustomEvent("cell:draft-unsent", { detail: sessionId }));

export function takeDraft(sessionId: string) {
  const d = pending.get(sessionId);
  pending.delete(sessionId);
  return d;
}

/** `#/s/<id>?draft=<testo>`: il testo va nel composer e il parametro sparisce dall'indirizzo. */
export function draftFromLocation(sessionId: string) {
  const q = location.hash.indexOf("?");
  if (q < 0) return;
  const params = new URLSearchParams(location.hash.slice(q + 1));
  const text = params.get("draft");
  if (!text) return;
  history.replaceState(history.state, "", location.hash.slice(0, q));
  sendToComposer(sessionId, text);
}
