// Parole e colori dei subagenti, comuni alla chat (Transcript), alla vista dei subagenti e alle card.
import type { Subagent } from "../hub";

/** Gli strumenti con cui Claude lancia un subagente. */
export const SUBAGENT_TOOLS = new Set(["Agent", "Task"]);

export const SUB_STATE: Record<Subagent["state"], string> = { work: "al lavoro", done: "finito", stopped: "interrotto" };
/** la classe del colore (board.css: st-work ambra, st-done azzurro, st-idle grigio) */
export const subTone = (s: Subagent["state"]) => (s === "work" ? "st-work" : s === "done" ? "st-done" : "st-idle");

/** "40 s", "3 min", "1 h 5 min" */
export function since(from: number | null, now = Date.now()) {
  if (!from) return "";
  const m = Math.max(0, Math.floor((now - from) / 60000));
  if (m < 1) return `${Math.max(1, Math.floor((now - from) / 1000))} s`;
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Un percorso diventa il nome del file; un comando resta com'è. */
const brief = (t: string) => (/^[^\s]*\/[^\s]+$/.test(t) ? t.split("/").pop()! : t);
export const lastStep = (s: Subagent) => (!s.last ? "" : s.last.tool ? `${s.last.tool} ${brief(s.last.text)}`.trim() : s.last.text);
export const subTitle = (s: Subagent) => s.description || s.type || "Subagente";

/** Sulle card (Plancia, home): "2 subagenti al lavoro". */
export const subagentBadge = (n?: { running: number; total: number }) => (n?.running ? `${n.running} ${n.running === 1 ? "subagente" : "subagenti"} al lavoro` : "");
