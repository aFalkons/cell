/**
 * I tipi di agente che Ghostex sa avviare (`ghostex agents types`) e quali hanno davvero il loro comando sul Mac:
 * Ghostex li elenca tutti, ma senza il comando la sessione nuova si apre su un "command not found".
 */

import { cliJson, run } from "./gx.ts";

export type AgentType = { id: string; name: string; installed: boolean };
type Raw = { agentId?: string; name?: string; command?: string };

/**
 * Il programma da cercare nel PATH, o null se non si capisce dal comando (variabili, virgolette, percorsi con spazi:
 * gli agenti su misura possono essere qualunque riga di shell). Nel dubbio l'agente risulta installato.
 */
export function programOf(command: string): string | null {
  const word = command
    .trim()
    .split(/\s+/)
    .find((w) => !/^\w+=/.test(w));
  return word && /^[\w./~-]+$/.test(word) && !word.startsWith("-") ? word : null;
}

/** Quelli di `bins` che la shell dell'utente trova: la stessa shell in cui Ghostex avvia gli agenti. */
async function found(bins: string[]): Promise<Set<string> | null> {
  try {
    const script = 'for c in "$@"; do command -v -- "${c/#\\~/$HOME}" >/dev/null 2>&1 && printf "cell-ok:%s\\n" "$c"; done; true';
    const out = await run(["/bin/zsh", "-lic", script, "cell", ...bins], 15_000);
    return new Set([...out.matchAll(/cell-ok:(.+)/g)].map((m) => m[1].trim()));
  } catch {
    return null; // la shell non risponde: meglio proporli tutti
  }
}

async function load(): Promise<AgentType[]> {
  const { agents = [] } = await cliJson<{ agents?: Raw[] }>(["agents", "types", "--json"]);
  const list = agents.filter((a) => a.agentId).map((a) => ({ id: a.agentId!, name: a.name ?? a.agentId!, bin: programOf(a.command ?? "") }));
  const bins = [...new Set(list.flatMap((a) => (a.bin ? [a.bin] : [])))];
  const ok = bins.length ? await found(bins) : null;
  return list.map(({ id, name, bin }) => ({ id, name, installed: !bin || !ok || ok.has(bin) }));
}

const FRESH_MS = 60_000;
let cache: { at: number; list: AgentType[] } | null = null;
let loading: Promise<AgentType[]> | null = null;

/** Subito quelli che sa già, e intanto li rilegge: la shell di login ci mette anche un secondo. */
export async function agentTypes(): Promise<AgentType[]> {
  if (!loading && (!cache || Date.now() - cache.at > FRESH_MS)) {
    loading = load()
      .then((list) => {
        cache = { at: Date.now(), list };
        return list;
      })
      .finally(() => (loading = null));
    if (cache) loading.catch(() => {});
  }
  return cache?.list ?? (await loading!);
}
