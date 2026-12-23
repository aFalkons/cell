// Gli agenti che Ghostex sa avviare: il nome, il segno di ognuno, chi lo fa, e quali sono installati sul Mac.
import { useEffect, useState } from "react";
import { hub, type AgentType } from "./hub";

const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "opencode" };
export const agentName = (a: string) => NAMES[a] ?? (a ? a.charAt(0).toUpperCase() + a.slice(1) : "Agente");

/** Chi lo fa: "Codex" da solo non dice che è quello di OpenAI. Solo dove il nome non basta già. */
export const MAKER: Record<string, string> = {
  claude: "Anthropic",
  "claude-cloud": "via GitHub",
  codex: "OpenAI",
  gemini: "Google",
  antigravity: "Google",
  copilot: "GitHub",
  grok: "xAI",
};

/** La classe del colore (board.css, .ag-*): la versione cloud di Claude ha quello di Claude. */
export const agentTone = (id: string) => (id === "claude-cloud" ? "ag-claude" : NAMES[id] ? `ag-${id}` : "ag-other");

/** Il segno di un agente, da mettere dentro un .bd-mark: una stella per Claude, un prompt per Codex, o l'iniziale. */
export function AgentGlyph({ agent, name, size }: { agent: string; name?: string; size: number }) {
  if (agent === "claude" || agent === "claude-cloud")
    // una stella a otto raggi: si riconosce a colpo d'occhio, senza copiare il marchio
    return (
      <svg viewBox="0 0 24 24" width={size * 0.6} height={size * 0.6} aria-hidden>
        <g stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
          <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" />
        </g>
      </svg>
    );
  if (agent === "codex")
    return (
      <svg viewBox="0 0 24 24" width={size * 0.6} height={size * 0.6} aria-hidden>
        <path d="m7 8 4 4-4 4M13 16h4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  return <b style={{ fontSize: size * 0.45 }}>{(name ?? agentName(agent)).charAt(0)}</b>;
}

let known: AgentType[] | null = null;
/** Prima Claude e Codex (i più usati), poi gli altri nell'ordine di Ghostex. */
const FIRST = ["claude", "codex"];
const rank = (id: string) => (FIRST.includes(id) ? FIRST.indexOf(id) : FIRST.length);

/**
 * Gli agenti da proporre, divisi fra quelli installati sul Mac e quelli da installare. Finché l'hub non ha risposto
 * (o se è vecchio e non lo sa dire) valgono tutti quelli dell'inventario, come installati.
 */
export function useAgentTypes(all: { id: string; name: string }[]): { ready: AgentType[]; missing: AgentType[] } {
  const [types, setTypes] = useState(known);
  useEffect(() => {
    let alive = true;
    hub.agentTypes().then(
      (r) => {
        known = r.agents;
        if (alive) setTypes(r.agents);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, []);
  const list = (types ?? all.map((a) => ({ ...a, installed: true }))).slice().sort((a, b) => rank(a.id) - rank(b.id));
  return { ready: list.filter((a) => a.installed), missing: list.filter((a) => !a.installed) };
}
