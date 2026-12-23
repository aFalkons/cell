/**
 * Coordinatori di Ghostex (`ghostex coordinator …`): un agente con cui parli che passa il lavoro a sessioni "thread",
 * le segue e ti riferisce. Dal telefono: crearne uno, vedere obiettivo e thread, chiudere/riaprire i thread,
 * addormentare quelli inattivi e segnare visti quelli finiti.
 */

import { BadRequest, cliJson, flag } from "./gx.ts";
import { inventory } from "./inventory.ts";

type Options = {
  agents?: {
    agentId: string;
    name: string;
    models?: { value: string; label: string; default?: boolean; efforts?: { value: string; label: string }[]; defaultEffort?: string }[];
  }[];
};

let cache: { at: number; options: Options } | null = null;
export async function coordinatorOptions(): Promise<Options> {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.options;
  const options = await cliJson<Options>(["coordinator", "options", "--json"], 30_000);
  cache = { at: Date.now(), options };
  return options;
}

const text = (v: unknown, max: number, what: string) => {
  const s = String(v ?? "").trim();
  if (s.length > max) throw new BadRequest(`${what} troppo lungo`);
  return s;
};

export async function createCoordinator(b: Record<string, unknown>) {
  const inv = await inventory();
  const projectId = String(b.projectId ?? "");
  if (!inv.projects.some((p) => p.id === projectId)) throw new BadRequest("progetto non valido");
  const opts = await coordinatorOptions();
  const agent = opts.agents?.find((a) => a.agentId === b.agent);
  if (!agent) throw new BadRequest("agente non valido per un coordinatore");
  const model = b.model ? agent.models?.find((m) => m.value === b.model) : undefined;
  if (b.model && !model) throw new BadRequest("modello non valido");
  if (b.effort && !(model ?? agent.models?.find((m) => m.default))?.efforts?.some((e) => e.value === b.effort)) throw new BadRequest("effort non valido");
  const title = text(b.title, 80, "titolo");
  const goal = text(b.goal, 400, "obiettivo");
  const task = text(b.task, 10_000, "primo compito");
  const r = await cliJson<Record<string, unknown>>(
    [
      "coordinator",
      "create",
      "--project-id",
      projectId,
      "--agent",
      agent.agentId,
      ...(model ? [flag("model", model.value)] : []),
      ...(b.effort ? [flag("effort", String(b.effort))] : []),
      ...(title ? [flag("title", title)] : []),
      ...(goal ? [flag("goal", goal)] : []),
      ...(task ? [flag("task", task)] : []),
      "--json",
    ],
    120_000,
  );
  // l'id della sessione creata, dovunque la CLI lo metta
  const find = (o: unknown): string | null => {
    if (!o || typeof o !== "object") return null;
    const x = o as Record<string, unknown>;
    if (typeof x.sessionId === "string") return x.sessionId;
    for (const v of Object.values(x)) {
      const f = find(v);
      if (f) return f;
    }
    return null;
  };
  return { ok: true, sessionId: find(r) };
}

/** Obiettivo, istruzioni, note e thread del coordinatore (anche quelli chiusi). */
export async function coordinatorStatus(sessionId: string) {
  return cliJson<Record<string, unknown>>(["coordinator", "status", "--coordinator", sessionId, "--all", "--json"], 60_000);
}

const isThreadOf = async (coordinatorId: string, threadId: unknown) => {
  const t = String(threadId ?? "");
  const s = (await inventory()).sessions.find((x) => x.id === t);
  if (!s || s.role !== "thread" || s.coordinatorId !== coordinatorId) throw new BadRequest("non è un thread di questo coordinatore");
  return t;
};

/** Azioni sui thread: chiudi (resolve), riapri, addormenta gli inattivi, segna visti i finiti. */
export async function threadAction(coordinatorId: string, b: Record<string, unknown>) {
  switch (b.action) {
    case "resolve":
      return cliJson(["coordinator", "resolve", await isThreadOf(coordinatorId, b.threadId), "--json"], 60_000);
    case "reopen":
      return cliJson(["coordinator", "reopen", await isThreadOf(coordinatorId, b.threadId), "--json"], 60_000);
    case "sleep":
      return cliJson(["coordinator", "sleep-inactive-threads", "--coordinator", coordinatorId, "--json"], 60_000);
    case "seen":
      return cliJson(["coordinator", "acknowledge-threads", "--coordinator", coordinatorId, "--json"], 60_000);
    default:
      throw new BadRequest("azione non valida");
  }
}
