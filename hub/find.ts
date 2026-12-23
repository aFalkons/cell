/**
 * Trova prompt (la GUI di `gx f`) e Aggiungi progetto (01, tabella CLI).
 * Tutto via CLI `ghostex`, argv diretto: niente shell, i valori passano come --nome=valore.
 */

import { homedir } from "node:os";
import { BadRequest, cli, cliJson, flag } from "./gx.ts";

const KEY = /^[0-9a-f]{8,64}$/;
const AGENT = /^[a-z][\w-]{0,31}$/;

const needKey = (k: unknown) => {
  const s = String(k ?? "");
  if (!KEY.test(s)) throw new BadRequest("prompt non valido");
  return s;
};

export type PromptRow = {
  key: string;
  agent: string;
  agentColor: string;
  text: string;
  textLength: number;
  truncated: boolean;
  title: string;
  project: string;
  projectName: string;
  sessionId: string;
  ts: number;
  favorite: boolean;
  /** offset in byte UTF-8 dentro `text`, uno per ogni byte evidenziato */
  highlights: number[];
};

const PAGE = 60;

export async function searchPrompts(o: { query: string; project: string; agents: string; offset: number; facets: boolean; refresh: boolean }) {
  const agents = o.agents
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  if (agents.some((a) => !AGENT.test(a))) throw new BadRequest("agente non valido");
  if (o.project && !o.project.startsWith("/")) throw new BadRequest("progetto non valido");
  const offset = Number.isInteger(o.offset) && o.offset > 0 ? o.offset : 0;
  const r = await cliJson<{
    total?: number;
    matched?: number;
    offset?: number;
    rows?: PromptRow[];
    agents?: { agent: string; color: string; present: boolean }[];
    projects?: { path: string; name: string }[];
  }>(
    [
      "search-agent-prompts",
      ...(o.query ? [flag("query", o.query)] : []),
      ...(o.project ? [flag("project", o.project)] : []),
      ...(agents.length ? [flag("agents", agents.join(","))] : []),
      ...(o.facets ? ["--include-facets", "true"] : []),
      ...(o.refresh ? ["--refresh", "true"] : []),
      "--limit",
      String(PAGE),
      "--offset",
      String(offset),
      "--text-limit",
      "260",
      "--json",
    ],
    60_000,
  );
  return {
    total: r.total ?? 0,
    matched: r.matched ?? 0,
    offset,
    pageSize: PAGE,
    rows: (r.rows ?? []).map((x) => ({
      key: x.key,
      agent: x.agent,
      agentColor: x.agentColor,
      text: x.text,
      textLength: x.textLength,
      truncated: x.truncated,
      title: x.title,
      project: x.project,
      projectName: x.projectName,
      sessionId: x.sessionId,
      ts: x.ts,
      favorite: x.favorite,
      highlights: x.highlights ?? [],
    })),
    ...(r.agents ? { agents: r.agents.filter((a) => a.present).map((a) => ({ agent: a.agent, color: a.color })) } : {}),
    ...(r.projects ? { projects: r.projects } : {}),
  };
}

export async function promptText(key: unknown) {
  const r = await cliJson<{ text?: string }>(["read-agent-prompt-text", flag("key", needKey(key)), "--json"]);
  return { text: r.text ?? "" };
}

export async function togglePromptFavorite(key: unknown, favorite: unknown) {
  const r = await cliJson<{ favorite?: boolean }>([
    "toggle-agent-prompt-favorite",
    flag("key", needKey(key)),
    ...(typeof favorite === "boolean" ? ["--favorite", String(favorite)] : []),
    "--json",
  ]);
  return { favorite: !!r.favorite };
}

type Plan =
  | { mode: "focus"; projectId: string; sessionId: string }
  | { mode: "launch"; agent: string; command: string[]; cwd: string; cwdExists: boolean; title: string };

/**
 * Riprendi o Fork di un prompt. Se la sessione è ancora aperta Ghostex risponde "focus" (la si apre);
 * altrimenti "launch": un comando (`claude --resume …`, `codex '<prompt>'`) da avviare in un terminale rapido.
 */
export async function launchPrompt(key: unknown, action: unknown, agent: unknown, title: unknown) {
  if (action !== "resume" && action !== "fork") throw new BadRequest("azione non valida");
  const forkAgent = action === "fork" ? String(agent ?? "claude") : null;
  if (forkAgent !== null && !AGENT.test(forkAgent)) throw new BadRequest("agente non valido");
  const plan = await cliJson<Plan>([
    "resolve-agent-prompt-launch",
    flag("key", needKey(key)),
    "--action",
    action,
    ...(forkAgent ? [flag("fork-agent", forkAgent)] : []),
    "--json",
  ]);
  if (plan.mode === "focus") return { mode: "focus" as const, projectId: plan.projectId, sessionId: plan.sessionId };
  if (plan.mode !== "launch" || !Array.isArray(plan.command) || !plan.command.length) throw new BadRequest("Ghostex non sa come riprendere questo prompt");
  if (!plan.cwdExists) throw new BadRequest(`La cartella non esiste più: ${plan.cwd}`);
  const name = String(title ?? "").trim().slice(0, 80) || plan.title;
  const out = await cli(["terminal", "--json", flag("cwd", plan.cwd), flag("title", name), "--", ...plan.command], 60_000);
  let created: Record<string, unknown> = {};
  try {
    created = JSON.parse(out.slice(out.indexOf("{")));
  } catch {}
  return { mode: "launch" as const, agent: plan.agent, sessionId: (created.sessionId as string) ?? null, projectId: (created.projectId as string) ?? null };
}

// ------------------------------------------------------------------ aggiungi progetto

const expand = (p: string) => (p === "~" ? homedir() : p.startsWith("~/") ? homedir() + p.slice(1) : p);

/** Le cartelle che cominciano con il percorso scritto (completamento come nel terminale). */
export async function browseDirectories(partial: string) {
  const path = expand(partial.trim() || "~/");
  if (!path.startsWith("/")) throw new BadRequest("scrivi un percorso che comincia con / o ~");
  const r = await cliJson<{ parentPath?: string; entries?: { name: string; fullPath: string }[] }>(["browse-directories", path, "--limit", "60", "--json"]);
  const home = homedir();
  return {
    parentPath: r.parentPath ?? null,
    entries: (r.entries ?? []).map((e) => ({ name: e.name, path: e.fullPath, display: e.fullPath.startsWith(home + "/") ? "~" + e.fullPath.slice(home.length) : e.fullPath })),
  };
}

export async function addProject(b: Record<string, unknown>) {
  const path = expand(String(b.path ?? "").trim()).replace(/\/+$/, "");
  if (!path.startsWith("/") || path.split("/").includes("..")) throw new BadRequest("percorso non valido");
  const name = String(b.name ?? "").trim().slice(0, 80);
  const r = await cliJson<{ project?: { projectId?: string } }>(["add-project", path, ...(name ? [flag("name", name)] : []), ...(b.create === true ? ["--create-if-missing"] : []), "--json"], 60_000);
  return { ok: true, path, projectId: r.project?.projectId ?? null };
}
