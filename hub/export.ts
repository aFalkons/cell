/**
 * Export e passaggio a un altro agente.
 * `ghostex export-transcript` scrive la conversazione in Markdown in <ghostex>/exports/; da lì la si legge sul telefono
 * oppure la si passa a una sessione nuova (`create-agent --first-input-draft`: il testo è pronto ma non inviato).
 */

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BadRequest, cli, cliJson, flag } from "./gx.ts";
import { inventory } from "./inventory.ts";

const ghostexHome = () => process.env.GHOSTEX_HOME ?? (process.env.XDG_DATA_HOME ? join(process.env.XDG_DATA_HOME, "ghostex") : join(homedir(), ".local/share/ghostex"));
const MAX_TEXT = 2_000_000;

type Include = { commands?: unknown; patches?: unknown; reasoning?: unknown };
const includeArgs = (o: Include) => [
  "--include-commands",
  String(o.commands === true),
  "--include-patches",
  String(o.patches === true),
  "--include-reasoning",
  String(o.reasoning === true),
];

async function projectOf(sessionId: string) {
  const s = (await inventory()).sessions.find((x) => x.id === sessionId);
  if (!s) throw new BadRequest("sessione non trovata");
  return s.projectId;
}

/** Quanti turni ha la conversazione e quanto pesa l'export degli ultimi N (per scegliere quanti tenerne). */
export async function countTurns(sessionId: string, o: Include) {
  const r = await cliJson<{ turns?: number; bytes?: number; lastTurnsBytes?: number[] }>(
    ["count-transcript-turns", sessionId, "--project-id", await projectOf(sessionId), ...includeArgs(o), "--json"],
    60_000,
  );
  return { turns: r.turns ?? 0, bytes: r.bytes ?? 0, lastTurnsBytes: r.lastTurnsBytes ?? [] };
}

/** Solo file dentro <ghostex>/exports (niente percorsi passati da fuori che escano di lì). */
function exportPath(p: unknown): string {
  const dir = realpathSync(join(ghostexHome(), "exports"));
  let real: string;
  try {
    real = realpathSync(String(p ?? ""));
  } catch {
    throw new BadRequest("export non trovato");
  }
  if (!real.startsWith(dir + "/") || !real.endsWith(".md")) throw new BadRequest("export non valido");
  return real;
}

export async function exportTranscript(sessionId: string, o: Include & { lastTurns?: unknown }) {
  const last = o.lastTurns == null || o.lastTurns === "" ? null : Number(o.lastTurns);
  if (last != null && (!Number.isInteger(last) || last < 1 || last > 10_000)) throw new BadRequest("numero di turni non valido");
  const r = await cliJson<{ path?: string; bytes?: number; turns?: number; keptTurns?: number }>(
    ["export-transcript", sessionId, "--project-id", await projectOf(sessionId), ...includeArgs(o), ...(last ? ["--last-turns", String(last)] : []), "--json"],
    120_000,
  );
  const path = exportPath(r.path);
  const file = Bun.file(path);
  const text = file.size > MAX_TEXT ? null : await file.text();
  const home = homedir();
  return {
    path,
    display: path.startsWith(home + "/") ? "~" + path.slice(home.length) : path,
    bytes: r.bytes ?? file.size,
    turns: r.turns ?? null,
    keptTurns: r.keptTurns ?? null,
    text,
  };
}

/** Una sessione nuova con un altro agente, con nel composer la richiesta di riprendere dall'export (non inviata). */
export async function handoff(sessionId: string, b: { path?: unknown; agentId?: unknown }) {
  const path = exportPath(b.path);
  const inv = await inventory();
  const agentId = String(b.agentId ?? "");
  if (!inv.agents.some((a) => a.id === agentId)) throw new BadRequest("agente non valido");
  const projectId = await projectOf(sessionId);
  const draft = `Riprendi il lavoro dalla conversazione esportata in ${path}: leggila e continua da dove si era fermata.`;
  await cli(["create-agent", agentId, "--project-id", projectId, flag("first-input-draft", draft)], 60_000);
  return { ok: true, agentId, projectId };
}
