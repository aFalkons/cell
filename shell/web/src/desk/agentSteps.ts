// Cosa sta facendo ogni agente, in una riga: l'ultimo passo della sua chat (GET /api/sessions/<id>/chat?limit=…).
// Serve alla card Agenti della Home e al widget: una memoria sola per tutti, così due card non chiedono due volte.
// - Chi lavora o ti aspetta si rilegge ogni 8 secondi; gli altri una volta, quando la loro riga si vede, e di nuovo
//   solo se è cambiato qualcosa (stato o ora dell'ultimo passo).
// - Al massimo tre richieste insieme: sono chat intere da leggere sul Mac, e gli agenti possono essere decine.
import { useEffect, useState } from "react";
import type { IconName } from "../icons";
import { stateOf } from "../board/Board";
import { askedBy, type ChatDoc } from "../chat/useChat";
import type { Session } from "../hub";

export type AgentStep = { text: string; icon?: IconName; tone: "ask" | "run" | "said" | "you" | "err" };

/** Lo strumento detto in italiano, con la sua icona: "Modifica Home.tsx" si capisce prima di "Edit Home.tsx". */
const TOOL: Record<string, [string, IconName]> = {
  Bash: ["Esegue", "terminal"],
  Edit: ["Modifica", "pencil"],
  MultiEdit: ["Modifica", "pencil"],
  Write: ["Scrive", "pencil"],
  NotebookEdit: ["Modifica", "pencil"],
  Read: ["Legge", "file"],
  Grep: ["Cerca", "search"],
  Glob: ["Cerca", "search"],
  WebFetch: ["Apre", "globe"],
  WebSearch: ["Cerca sul web", "globe"],
  Task: ["Lancia un agente:", "agent"],
  Agent: ["Lancia un agente:", "agent"],
  SendMessage: ["Scrive a un agente", "send"],
  Skill: ["Usa la skill", "spark"],
  TodoWrite: ["Aggiorna la sua lista", "checkSquare"],
  TaskCreate: ["Aggiorna la sua lista", "checkSquare"],
  TaskUpdate: ["Aggiorna la sua lista", "checkSquare"],
  AskUserQuestion: ["Ti fa una domanda", "agent"],
};
/** Gli strumenti dei server MCP si chiamano mcp__server__azione: basta l'azione. */
const toolName = (n: string) => n.replace(/^mcp__.*__/, "").replace(/_/g, " ");
const oneLine = (t: string) => t.replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim().slice(0, 240);
/** Un percorso diventa il nome del file; di un comando si toglie il "cd …" iniziale, che non dice cosa fa. */
const brief = (s: string) => {
  if (/^[^\s]*\/[^\s]+$/.test(s)) return s.split("/").pop()!;
  const rest = s.replace(/^\s*(cd\s+\S+\s*(&&|;)\s*)+/, "");
  return (rest || s).replace(/\/Users\/[^/\s]+/g, "~");
};

function stepOf(s: Session, d: Pick<ChatDoc, "items" | "pending">): AgentStep | null {
  if (d.pending?.kind === "approval") return { tone: "ask", text: oneLine(`Chiede il permesso: ${d.pending.tool} ${d.pending.detail}`) };
  if (d.pending) return { tone: "ask", text: oneLine(askedBy(d.pending) || "Ti ha fatto una domanda") };
  if (s.needsYou && s.note) return { tone: "ask", text: oneLine(s.note) };
  const working = stateOf(s).key === "work";
  for (let i = d.items.length - 1; i >= 0; i--) {
    const it = d.items[i];
    if (it.kind === "assistant" && oneLine(it.text)) return { tone: "said", text: oneLine(it.text) };
    if (it.kind === "user" && oneLine(it.text)) return { tone: "you", text: `${it.fromAgent ? "Agente" : "Tu"}: ${oneLine(it.text)}` };
    // a chi è fermo interessa cosa ha detto alla fine, non l'ultimo file che ha letto
    if (it.kind === "tool" && working) {
      const [verb, icon] = TOOL[it.name] ?? [toolName(it.name), "spark" as IconName];
      return { tone: it.isError ? "err" : "run", icon, text: oneLine(`${verb} ${brief(it.summary)}`) };
    }
  }
  return null;
}

const LIVE_MS = 8000;
const RETRY_MS = 20_000;
const MAX_AT_ONCE = 3;
type Entry = { stamp: string; at: number; step: AgentStep | null; failed: boolean };
const cache = new Map<string, Entry>();
const busy = new Set<string>();
const subs = new Set<() => void>();

const stampOf = (s: Session) => `${s.indicator}|${s.needsYou}|${s.note}|${s.lastAt}`;
const isLive = (s: Session) => ["work", "wait"].includes(stateOf(s).key);

function stale(s: Session, now: number): boolean {
  const e = cache.get(s.id);
  if (!e) return true;
  if (e.failed) return now - e.at > RETRY_MS;
  return isLive(s) ? now - e.at > LIVE_MS : e.stamp !== stampOf(s);
}

function pump(wanted: Session[]) {
  const now = Date.now();
  // prima chi lavora o ti aspetta: è quello che si guarda
  const queue = wanted.filter((s) => !busy.has(s.id) && stale(s, now)).sort((a, b) => Number(isLive(b)) - Number(isLive(a)));
  for (const s of queue.slice(0, Math.max(0, MAX_AT_ONCE - busy.size))) {
    busy.add(s.id);
    const stamp = stampOf(s);
    fetch(`/api/sessions/${encodeURIComponent(s.id)}/chat?limit=8`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const d = (await r.json()) as ChatDoc;
        cache.set(s.id, { stamp, at: Date.now(), step: stepOf(s, { items: d.items ?? [], pending: d.pending ?? null }), failed: false });
      })
      // un errore non cancella quello che si sapeva: si riprova fra un po'
      .catch(() => cache.set(s.id, { stamp, at: Date.now(), step: cache.get(s.id)?.step ?? null, failed: true }))
      .finally(() => {
        busy.delete(s.id);
        subs.forEach((f) => f());
      });
  }
}

/**
 * L'ultimo passo degli agenti in vista. `seen`: gli id delle righe comparse sullo schermo; `on`: false se la card non
 * si vede (un'altra pagina dei Tasti): si tiene quello che c'è e non si chiede niente.
 */
export function useAgentSteps(agents: Session[], seen: Set<string>, on: boolean): (s: Session) => AgentStep | null | undefined {
  const [, bump] = useState(0);
  const wanted = agents.filter((s) => seen.has(s.id));
  const key = wanted.map((s) => `${s.id}:${stampOf(s)}`).join(",");
  useEffect(() => {
    if (!on) return;
    const go = () => document.visibilityState === "visible" && pump(wanted);
    const fn = () => (bump((x) => x + 1), go()); // finita una richiesta, parte la prossima della fila
    subs.add(fn);
    go();
    const t = setInterval(go, 2000);
    document.addEventListener("visibilitychange", go);
    return () => {
      subs.delete(fn);
      clearInterval(t);
      document.removeEventListener("visibilitychange", go);
    };
  }, [key, on]); // eslint-disable-line react-hooks/exhaustive-deps
  return (s) => cache.get(s.id)?.step;
}
