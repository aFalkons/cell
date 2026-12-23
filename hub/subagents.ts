/**
 * I subagenti che Claude Code lancia da una sessione (strumento Agent/Task), letti dai suoi file sul Mac.
 * Ghostex non manda più agentFleet, ma Claude scrive per ogni subagente due file accanto al transcript della
 * sessione: ~/.claude/projects/<cartella>/<agentSessionId>/subagents/agent-<id>.meta.json (descrizione, tipo,
 * modello, toolUseId della chiamata, chi l'ha lanciato) e agent-<id>.jsonl (la sua conversazione).
 * Da qui: cosa fa, se è ancora al lavoro (la coda del jsonl), l'ultimo passo e la risposta finale.
 * La conversazione intera si legge con `ghostex read-session-chat <sessione> --subagent=<id>` (chat.ts).
 */

import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { summarize } from "./chat.ts";

export type SubagentState = "work" | "done" | "stopped";
export type Subagent = {
  id: string;
  /** quello che gli ha chiesto l'agente, in poche parole (la description della chiamata) */
  description: string;
  /** general-purpose, Explore, Plan… */
  type: string;
  model: string;
  toolUseId: string;
  /** il subagente che l'ha lanciato, se è un subagente di un subagente */
  parentId: string | null;
  depth: number;
  background: boolean;
  state: SubagentState;
  startedAt: number | null;
  updatedAt: number;
  /** l'ultimo passo: uno strumento (Bash, Read…) con il suo riassunto, o una frase */
  last: { tool: string | null; text: string } | null;
  /** la risposta finale, quando ha finito */
  result: string | null;
};
export type SubagentCount = { running: number; total: number };

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
const ID = /^[\w-]{6,80}$/;

// ------------------------------------------------------------------ dove stanno

/** agentSessionId → cartella del progetto di Claude che contiene <id>.jsonl (null: non trovata, si riprova dopo 60 s) */
const projectDirs = new Map<string, { dir: string | null; at: number }>();

/** La cartella dei subagenti di una sessione di Claude, se ne ha lanciato almeno uno. */
export function subagentsDir(agentSessionId: string, projectPath = ""): string | null {
  if (!ID.test(agentSessionId)) return null;
  let hit = projectDirs.get(agentSessionId);
  if (!hit || (!hit.dir && Date.now() - hit.at > 60_000)) {
    const root = join(claudeHome(), "projects");
    const has = (d: string) => existsSync(join(d, `${agentSessionId}.jsonl`)) || existsSync(join(d, agentSessionId));
    // il nome della cartella è il percorso del progetto con ogni carattere strano al posto di "-"
    let dir: string | null = projectPath ? join(root, projectPath.replace(/[^a-zA-Z0-9]/g, "-")) : null;
    if (!dir || !has(dir)) {
      dir = null;
      try {
        for (const name of readdirSync(root)) if (has(join(root, name))) {
          dir = join(root, name);
          break;
        }
      } catch {}
    }
    projectDirs.set(agentSessionId, (hit = { dir, at: Date.now() }));
  }
  if (!hit.dir) return null;
  const d = join(hit.dir, agentSessionId, "subagents");
  return existsSync(d) ? d : null;
}

// ------------------------------------------------------------------ lettura di un subagente

type Meta = { agentType?: string; description?: string; toolUseId?: string; parentAgentId?: string; spawnDepth?: number; requestShape?: string; model?: string };
type Tail = { ended: boolean; last: Subagent["last"]; result: string | null };
type Entry = { type?: string; message?: { stop_reason?: string | null; content?: unknown } };
type Block = { type?: string; text?: string; name?: string; input?: unknown };

const metas = new Map<string, { mtime: number; meta: Meta }>();
const tails = new Map<string, { mtime: number; size: number; tail: Tail }>();
const heads = new Map<string, number | null>();

function readMeta(path: string): Meta {
  const mtime = statSync(path).mtimeMs;
  const hit = metas.get(path);
  if (hit && hit.mtime === mtime) return hit.meta;
  let meta: Meta = {};
  try {
    meta = JSON.parse(readFileSync(path, "utf8")) as Meta;
  } catch {}
  metas.set(path, { mtime, meta });
  return meta;
}

/** Gli ultimi `bytes` del file (le righe intere). */
function readEnd(path: string, size: number, bytes: number): string[] {
  const n = Math.min(size, bytes);
  const buf = Buffer.alloc(n);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, n, size - n);
  } finally {
    closeSync(fd);
  }
  const lines = buf.toString("utf8").split("\n");
  if (n < size) lines.shift(); // la prima è a metà
  return lines;
}

const oneLine = (t: string, max = 240) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/**
 * Dalla coda della conversazione: ha finito? (l'ultimo messaggio è una risposta chiusa, non una chiamata a uno
 * strumento o un risultato da leggere), l'ultimo passo e la risposta finale.
 */
export function parseTail(lines: string[]): Tail | null {
  let ended: boolean | null = null;
  let newPrompt = false;
  let last: Subagent["last"] = null;
  let result: string | null = null;
  const clipResult = (t: string) => (t.length > 1200 ? `${t.slice(0, 1200)}…` : t);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    let e: Entry;
    try {
      e = JSON.parse(line) as Entry;
    } catch {
      continue;
    }
    if (e.type !== "assistant" && e.type !== "user") continue;
    const content = e.message?.content;
    const blocks = Array.isArray(content) ? (content as Block[]) : typeof content === "string" ? [{ type: "text", text: content }] : [];
    if (e.type === "user") {
      // un messaggio nuovo dopo l'ultima risposta (SendMessage lo riprende): è di nuovo al lavoro
      if (ended === null && blocks.some((b) => b.type === "text" && b.text?.trim())) newPrompt = true;
      continue;
    }
    // Claude scrive un blocco per riga: la riga più recente dice come è finito il messaggio
    if (ended === null) {
      // in sottofondo il subagente consegna il resoconto con SubagentHandback; davanti, con una risposta normale
      const handback = blocks.find((b) => b.type === "tool_use" && b.name === "SubagentHandback");
      if (handback) {
        ended = true;
        const msg = (handback.input as { message?: unknown } | undefined)?.message;
        if (typeof msg === "string" && msg.trim()) result = clipResult(msg.trim());
      } else {
        ended = (e.message?.stop_reason === "end_turn" || e.message?.stop_reason === "stop_sequence") && !blocks.some((b) => b.type === "tool_use");
      }
      if (newPrompt) ended = false;
    }
    for (let j = blocks.length - 1; j >= 0 && !last; j--) {
      const b = blocks[j];
      if (b.type === "tool_use" && b.name && b.name !== "SubagentHandback") last = { tool: b.name, text: summarize(b.name, b.input) };
      else if (b.type === "text" && b.text?.trim()) last = { tool: null, text: oneLine(b.text) };
    }
    if (ended && result === null) {
      const text = blocks.filter((b) => b.type === "text" && b.text).map((b) => b.text!.trim()).join("\n\n");
      if (text) result = clipResult(text);
    }
    if (last && (!ended || result !== null)) break;
  }
  return ended === null ? null : { ended, last, result };
}

function readTail(path: string, mtime: number, size: number): Tail {
  const hit = tails.get(path);
  if (hit && hit.mtime === mtime && hit.size === size) return hit.tail;
  // una riga sola (il risultato di un Read lungo) può superare la coda: si allarga finché serve
  let tail: Tail | null = null;
  for (const bytes of [128 * 1024, 1024 * 1024, 8 * 1024 * 1024]) {
    tail = parseTail(readEnd(path, size, bytes));
    if (tail || bytes >= size) break;
  }
  tail ??= { ended: false, last: null, result: null };
  tails.set(path, { mtime, size, tail });
  return tail;
}

/** Quando è partito: il timestamp della prima riga. */
function readStart(path: string): number | null {
  if (heads.has(path)) return heads.get(path)!;
  let at: number | null = null;
  try {
    const fd = openSync(path, "r");
    const buf = Buffer.alloc(4096);
    const n = readSync(fd, buf, 0, 4096, 0);
    closeSync(fd);
    const m = buf.toString("utf8", 0, n).match(/"timestamp":"([^"]+)"/);
    at = m ? Date.parse(m[1]) || null : null;
  } catch {}
  heads.set(path, at);
  return at;
}

/**
 * Al lavoro: non ha finito e ha scritto da poco (90 s), oppure la sessione che l'ha lanciato è ancora al lavoro
 * (un comando lungo non scrive niente finché non finisce). Altrimenti si è fermato a metà (interrotto).
 */
export function stateOf(ended: boolean, idleMs: number, parentBusy: boolean): SubagentState {
  if (ended) return "done";
  if (idleMs < 90_000 || (parentBusy && idleMs < 30 * 60_000)) return "work";
  return "stopped";
}

// ------------------------------------------------------------------ elenco

/** I subagenti di una sessione: prima quelli al lavoro, poi i più recenti. */
export function listSubagents(agentSessionId: string, projectPath = "", parentBusy = false, now = Date.now()): Subagent[] {
  const dir = subagentsDir(agentSessionId, projectPath);
  if (!dir) return [];
  const out: Subagent[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  for (const name of names) {
    const m = name.match(/^agent-([\w-]+)\.jsonl$/);
    if (!m) continue;
    const id = m[1];
    const path = join(dir, name);
    try {
      const st = statSync(path);
      const metaPath = join(dir, `agent-${id}.meta.json`);
      const meta = existsSync(metaPath) ? readMeta(metaPath) : {};
      const tail = readTail(path, st.mtimeMs, st.size);
      out.push({
        id,
        description: meta.description ?? "",
        type: meta.agentType ?? "",
        model: meta.model ?? "",
        toolUseId: meta.toolUseId ?? "",
        parentId: meta.parentAgentId ?? null,
        depth: meta.spawnDepth ?? 1,
        background: meta.requestShape === "background",
        state: stateOf(tail.ended, now - st.mtimeMs, parentBusy),
        startedAt: readStart(path),
        updatedAt: Math.round(st.mtimeMs),
        last: tail.last,
        result: tail.result,
      });
    } catch {}
  }
  const rank = (s: Subagent) => (s.state === "work" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

/** Per l'inventario: quanti al lavoro e quanti in tutto (solo stat dei file; la coda si rilegge se cambia). */
export function countSubagents(agentSessionId: string, projectPath = "", parentBusy = false): SubagentCount | null {
  const list = listSubagents(agentSessionId, projectPath, parentBusy);
  if (!list.length) return null;
  return { running: list.filter((s) => s.state === "work").length, total: list.length };
}

/** toolUseId della chiamata Agent → id del subagente (per le chiamate ancora senza risultato). */
export function subagentIdsByToolUse(agentSessionId: string): Map<string, string> {
  const map = new Map<string, string>();
  const dir = subagentsDir(agentSessionId);
  if (!dir) return map;
  try {
    for (const name of readdirSync(dir)) {
      const m = name.match(/^agent-([\w-]+)\.meta\.json$/);
      if (!m) continue;
      const meta = readMeta(join(dir, name));
      if (meta.toolUseId) map.set(meta.toolUseId, m[1]);
    }
  } catch {}
  return map;
}
