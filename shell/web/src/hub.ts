import type { ChatDoc } from "./chat/useChat";
// Client dell'hub sul Mac (hub/server.ts). Le chiamate sono relative: in sviluppo Vite le inoltra
// all'hub (vite.config.ts), altrimenti la pagina è servita dall'hub stesso.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { liveStream } from "./liveStream";

export type Indicator = "approval" | "question" | "failed" | "working" | "attention" | "background" | null;

export type Session = {
  id: string;
  projectId: string;
  groupId: string;
  title: string;
  agent: string;
  kind: string;
  display: string;
  indicator: Indicator;
  needsYou: boolean;
  done: boolean;
  note: string | null;
  isLive: boolean;
  isSleeping: boolean;
  isPinned: boolean;
  isParked: boolean;
  tag: string;
  queued: number;
  sendFailed: boolean;
  /** indicator "failed": perché, in due parole ("Limite finito"); la frase intera è in note */
  problem: string | null;
  lastAt: string;
  createdAt: string;
  attentionAt: string;
  workingSince: string;
  /** coordinatore o thread di un coordinatore (hub/inventory.ts) */
  role: "coordinator" | "thread" | null;
  coordinatorId: string | null;
  threadState: string | null;
  /** subagenti lanciati da Claude (strumento Agent): quanti al lavoro e quanti in tutto; assente se nessuno */
  subagents?: { running: number; total: number };
};

/** Un subagente di una sessione di Claude (hub/subagents.ts). */
export type Subagent = {
  id: string;
  description: string;
  type: string;
  model: string;
  toolUseId: string;
  parentId: string | null;
  depth: number;
  background: boolean;
  state: "work" | "done" | "stopped";
  startedAt: number | null;
  updatedAt: number;
  last: { tool: string | null; text: string } | null;
  result: string | null;
};
export type Project = { id: string; name: string; path: string; /** la cartella personale e "No project", che Ghostex aggiunge da sé */ builtIn?: true };
/** Un tipo di agente che Ghostex sa avviare; installed: il suo comando c'è davvero sul Mac (hub/agentTypes.ts). */
export type AgentType = { id: string; name: string; installed: boolean };
export type Inventory = {
  at: string;
  projects: Project[];
  sessions: Session[];
  agents: { id: string; name: string }[];
  counts: { needsYou: number; working: number; done: number };
};

export type PreviousSession = { sessionId: string; projectId: string; projectTitle?: string; displayTitle?: string; title?: string; agentName?: string; closedAt?: string };

export type DocsEntry = { path: string; name: string; kind: "file" | "directory"; depth: number; modifiedAt: string | null; size: number | null };
export type FileView = {
  path: string;
  name: string;
  size: number | null;
  modifiedAt: string | null;
  kind: "markdown" | "html" | "text" | "image" | "video" | "audio" | "binary" | "large";
  text?: string;
};
export type GitChanges = {
  isRepo: boolean;
  patch: string;
  baseLabel: string;
  branch: string | null;
  onDefaultBranch: boolean;
  truncated: boolean;
  tooLargePaths: string[];
  untrackedPaths: string[];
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
  highlights: number[];
};
export type PromptSearch = {
  total: number;
  matched: number;
  offset: number;
  pageSize: number;
  rows: PromptRow[];
  agents?: { agent: string; color: string }[];
  projects?: { path: string; name: string }[];
};
export type ModelMenu = {
  agent: string;
  known: boolean;
  effortIsDefault: boolean;
  models: { value: string; label: string; description: string; efforts: string[]; defaultEffort: string | null; fast: boolean }[];
  effortLabels: Record<string, string>;
  fastNotes: string;
  modes: { value: string; label: string; hint: string }[];
};
export type SavedPrompt = { promptId: string; content: string; projectId: string | null; projectName: string | null; updatedAt: string };
export type ChatSearchResult = {
  query: string;
  matches: number;
  total: number | null;
  results: { id: string; role: "user" | "assistant"; at: number | null; text: string; fromAgent?: string }[];
};
export type Setting = {
  key: string;
  title: string;
  subtitle: string;
  tab: string;
  tabTitle: string;
  section: string;
  type: "boolean" | "enum" | "number" | "string";
  options: { label: string; value: string }[] | null;
  min: number | null;
  max: number | null;
  step: number | null;
  advanced: boolean;
  value: unknown;
  defaultValue: unknown;
  changed: boolean;
  masked: boolean;
};
export type Off = { off: true; message: string; setting: { key: string; value: boolean } };
export type ScheduledMsg = {
  id: string;
  sessionId: string;
  text: string;
  at: number | null;
  when: "time" | "all-idle";
  state: "waiting" | "sending" | "sent" | "failed" | "missed";
  error?: string;
};
export type ExportResult = { path: string; display: string; bytes: number; turns: number | null; keptTurns: number | null; text: string | null };
export type CoordinatorStatus = {
  coordinator: { sessionId: string; title: string; agentId: string; goal: string; instructions: string; memory: unknown[] };
  threads: {
    sessionId: string;
    title: string;
    state: string;
    task: string;
    lastReport: string | null;
    reportedAt: string | null;
    resolvedAt: string | null;
    agentId: string;
    activity: string;
  }[];
};
export type CoordinatorOptions = {
  agents: {
    agentId: string;
    name: string;
    models?: { value: string; label: string; default?: boolean; efforts?: { value: string; label: string }[]; defaultEffort?: string }[];
  }[];
};
export type GitFile = { path: string; from: string | null; index: string; work: string; staged: boolean; unstaged: boolean; untracked: boolean; conflict: boolean };
export type GitStatus =
  | { isRepo: false }
  | { isRepo: true; root: string; branch: string | null; head: string; detached: boolean; upstream: string | null; ahead: number; behind: number; files: GitFile[]; stashes: number };
export type GitCommit = { sha: string; parents: string[]; author: string; date: number; refs: string[]; subject: string };
export type GitCommitDetail = GitCommit & { email: string; message: string; files: { path: string; add: number | null; del: number | null }[]; patch: string; truncated: boolean };
type GitRef = { full: string; name: string; sha: string; upstream: string | null; ahead: number; behind: number; gone: boolean; date: number; subject: string; current: boolean };
export type GitRefs = { local: GitRef[]; remote: GitRef[]; tags: GitRef[]; stashes: { ref: string; date: number; subject: string }[]; remotes: string[] };
export type DirEntry = { name: string; path: string; display: string };

/**
 * web: serve una pagina (le API e le porte interne no); title: il titolo della pagina; app: la cartella dentro il
 * progetto da cui è partito. Solo per i server dei progetti. since: da quando è acceso.
 */
export type Port = { port: number; command: string; folder: string | null; projectId?: string | null; local: boolean; web?: boolean; title?: string | null; app?: string | null; since?: string | null };

/** Riassunto di un progetto per la home: ramo, file modificati, commit avanti/indietro, porte dei suoi server (sites: quelle con una pagina). */
export type ProjectSummary = { isRepo: boolean; branch: string | null; dirty: number; ahead: number; behind: number; ports: number[]; sites?: number[] };

/** Le porte da far vedere di un progetto: i siti, non le porte interne (con un hub vecchio, tutte). */
export const sitesOf = (s?: ProjectSummary): number[] => s?.sites ?? s?.ports ?? [];

export type Attachment = { path: string; kind: "Image" | "Video" | "Audio" | "PDF" | "File" };

/** Una riga del popup `/` o `@` del composer (hub/suggest.ts). */
export type Suggestion = { label: string; insert: string; detail?: string; section?: string };

export type Answer =
  | { kind: "question"; selections: { indices: number[]; other?: string }[] }
  | { kind: "form"; id: string; selections: { indices?: number[]; other?: string }[] }
  | { kind: "approval"; allow: boolean }
  | { kind: "terminalChoice"; choiceIndex: number };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
}
const post = <T = { ok: boolean }>(path: string, body: unknown = {}) =>
  call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** sessionId: la sessione appena nata */
type Created = { ok: boolean; sessionId?: string | null };

/** Un dispositivo collegato all'hub (hub/access.ts). */
export type Device = { id: string; name: string; ip: string | null; createdAt: number; lastSeen: number; me: boolean; online: boolean };
type Addresses = { https: string | null; http: string | null; local: string };

export const hub = {
  devices: () => call<{ devices: Device[]; addresses: Addresses; lan: boolean; voice: boolean }>("/api/devices"),
  deviceCode: () => post<{ code: string; until: number; addresses: Addresses; qr: string[] | null }>("/api/devices/code"),
  renameDevice: (id: string, name: string) => post("/api/devices/rename", { id, name }),
  revokeDevice: (id: string) => post("/api/devices/revoke", { id }),
  action: (id: string, action: string, body: unknown = {}) => post(`/api/sessions/${id}/${action}`, body),
  send: (id: string, text: string, mode: "send" | "queue" | "interrupt" = "send", attachments: Attachment[] = []) =>
    post(`/api/sessions/${id}/message`, { text, mode, attachments }),
  files: (pid: string, path: string) => call<{ path: string; entries: DocsEntry[] }>(`/api/projects/${pid}/files?path=${encodeURIComponent(path)}`),
  searchFiles: (pid: string, q: string) => call<{ entries: DocsEntry[]; truncated: boolean }>(`/api/projects/${pid}/search?q=${encodeURIComponent(q)}`),
  file: (pid: string, path: string) => call<FileView>(`/api/projects/${pid}/file?path=${encodeURIComponent(path)}`),
  rawUrl: (pid: string, path: string) => `/api/projects/${pid}/raw?path=${encodeURIComponent(path)}`,
  changes: (pid: string, scope: "main" | "uncommitted") => call<GitChanges>(`/api/projects/${pid}/changes?scope=${scope}`),
  ports: () => call<{ ports: Port[] }>("/api/ports"),
  projectsSummary: (fresh = false) => call<{ projects: Record<string, ProjectSummary> }>(`/api/projects/summary${fresh ? "?fresh=1" : ""}`),
  prompts: (o: { q: string; agents: string[]; project: string; offset: number; facets: boolean; refresh: boolean }) =>
    call<PromptSearch>(
      `/api/prompts?${new URLSearchParams({ q: o.q, agents: o.agents.join(","), project: o.project, offset: String(o.offset), facets: o.facets ? "1" : "", refresh: o.refresh ? "1" : "" })}`,
    ),
  promptText: (key: string) => call<{ text: string }>(`/api/prompts/${key}/text`),
  promptFavorite: (key: string, favorite: boolean) => post<{ favorite: boolean }>(`/api/prompts/${key}/favorite`, { favorite }),
  promptLaunch: (key: string, action: "resume" | "fork", agent: string | undefined, title: string) =>
    post<{ mode: "focus" | "launch"; sessionId: string | null; projectId: string | null; agent?: string }>(`/api/prompts/${key}/launch`, { action, agent, title }),
  models: (agent: string) => call<ModelMenu>(`/api/models?agent=${encodeURIComponent(agent)}`),
  subagentChat: (id: string, subagent: string, before?: number) =>
    call<ChatDoc>(`/api/sessions/${id}/chat?subagent=${encodeURIComponent(subagent)}${before != null ? `&before=${before}` : ""}`),
  subagents: (id: string) => call<{ items: Subagent[] }>(`/api/sessions/${id}/subagents`),
  stash: (id: string, text: string) => post<{ ok: boolean }>(`/api/sessions/${id}/stash`, { text }),
  savedPrompts: (projectId?: string) => call<{ prompts: SavedPrompt[] }>(`/api/saved-prompts${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  deleteSavedPrompt: (promptId: string) => post("/api/saved-prompts/delete", { promptId }),
  searchChat: (id: string, q: string) => call<ChatSearchResult>(`/api/sessions/${id}/search?q=${encodeURIComponent(q)}`),
  settings: (fresh = false) => call<{ tabs: { id: string; title: string; count: number }[]; settings: Setting[] }>(`/api/settings${fresh ? "?fresh=1" : ""}`),
  setSetting: (key: string, value: unknown) => post<{ setting: Setting | null }>("/api/settings", { key, value }),
  resetSetting: (key: string) => post<{ setting: Setting | null }>("/api/settings/reset", { key }),
  catchUp: (id: string, refresh = false) => call<{ text: string } | Off>(`/api/sessions/${id}/catchup${refresh ? "?refresh=1" : ""}`),
  note: (id: string) => call<{ note: string } | Off>(`/api/sessions/${id}/note`),
  saveNote: (id: string, note: string) => post<{ note: string }>(`/api/sessions/${id}/note`, { note }),
  scheduled: (id: string) => call<{ items: ScheduledMsg[] }>(`/api/sessions/${id}/scheduled`),
  schedule: (id: string, b: { text: string; delayMs?: number; at?: number; when?: "all-idle" }) => post<ScheduledMsg>(`/api/sessions/${id}/schedule`, b),
  cancelScheduled: (sid: string) => post("/api/scheduled/cancel", { id: sid }),
  exportTurns: (id: string, inc: { commands: boolean; patches: boolean; reasoning: boolean }) =>
    call<{ turns: number; bytes: number; lastTurnsBytes: number[] }>(
      `/api/sessions/${id}/turns?commands=${inc.commands ? 1 : 0}&patches=${inc.patches ? 1 : 0}&reasoning=${inc.reasoning ? 1 : 0}`,
    ),
  exportChat: (id: string, b: { commands: boolean; patches: boolean; reasoning: boolean; lastTurns: number | null }) => post<ExportResult>(`/api/sessions/${id}/export`, b),
  handoff: (id: string, path: string, agentId: string) => post(`/api/sessions/${id}/handoff`, { path, agentId }),
  coordinator: (id: string) => call<CoordinatorStatus>(`/api/sessions/${id}/coordinator`),
  threadAction: (id: string, b: { action: string; threadId?: string }) => post(`/api/sessions/${id}/threads`, b),
  coordinatorOptions: () => call<CoordinatorOptions>("/api/coordinators/options"),
  createCoordinator: (b: { projectId: string; agent: string; model: string; effort: string; title: string; goal: string; task: string }) =>
    post<{ ok: boolean; sessionId: string | null }>("/api/coordinators", b),
  /** Risposta a una richiesta di segreto: l'hub la accetta solo su connessioni cifrate (Tailscale o cavo). */
  answerSecret: (id: string, b: { requestId: string; secret?: string; decline?: true }) => post(`/api/sessions/${id}/secret`, b),
  gitStatus: (pid: string) => call<GitStatus>(`/api/git/${pid}/status`),
  gitLog: (pid: string, skip: number, limit: number) => call<{ commits: GitCommit[]; hasMore: boolean }>(`/api/git/${pid}/log?skip=${skip}&limit=${limit}`),
  gitCommit: (pid: string, sha: string) => call<GitCommitDetail>(`/api/git/${pid}/commit?sha=${encodeURIComponent(sha)}`),
  gitDiff: (pid: string, path: string, staged: boolean) =>
    call<{ patch: string; truncated: boolean }>(`/api/git/${pid}/diff?path=${encodeURIComponent(path)}&staged=${staged ? 1 : 0}`),
  gitRefs: (pid: string) => call<GitRefs>(`/api/git/${pid}/refs`),
  gitAction: (pid: string, body: Record<string, unknown>) => post(`/api/git/${pid}/action`, body),
  dirs: (path: string) => call<{ parentPath: string | null; entries: DirEntry[] }>(`/api/dirs?path=${encodeURIComponent(path)}`),
  addProject: (path: string, name: string, create: boolean) => post<{ ok: boolean; path: string; projectId?: string | null }>("/api/projects", { path, name, create }),
  /** tlsPort: lo stesso proxy in https (c'è se l'hub ha il certificato), per le pagine https come l'iPad */
  preview: (port: number) => post<{ proxyPort: number; tlsPort?: number | null }>(`/api/preview/${port}`),
  /** Trascrizione sul Mac (whisper.cpp, italiano) di un WAV in base64. */
  transcribe: (wav: string) => post<{ text: string }>("/api/transcribe", { wav }),
  attach: (id: string, file: { name: string; mime: string; data: string }) => post<Attachment>(`/api/sessions/${id}/attach`, file),
  queue: (id: string, action: string, promptId: string, extra: object = {}) => post(`/api/sessions/${id}/queue`, { action, promptId, ...extra }),
  answer: (id: string, a: Answer) => post(`/api/sessions/${id}/answer`, a),
  interrupt: (id: string) => post(`/api/sessions/${id}/interrupt`),
  seen: (id: string) => post(`/api/sessions/${id}/seen`),
  suggest: (id: string, kind: "slash" | "file", q = "") =>
    call<{ items: Suggestion[]; truncated?: boolean }>(`/api/sessions/${id}/suggest?kind=${kind}&q=${encodeURIComponent(q)}`),
  agentTypes: () => call<{ agents: AgentType[] }>("/api/agents"),
  createAgent: (projectId: string, agentId: string) => post<Created>("/api/agents", { projectId, agentId }),
  createTerminal: (projectId: string) => post<Created>("/api/terminals", { projectId }),
  previous: (query = "") => call<{ results: PreviousSession[] }>(`/api/previous${query ? `?query=${encodeURIComponent(query)}` : ""}`),
  restore: (projectId: string, sessionId: string) => post("/api/previous/restore", { projectId, sessionId }),
};

// ------------------------------------------------------------------ inventario in tempo reale

type InventoryState = { inv: Inventory | null; error: string | null; connected: boolean };
export const InventoryContext = createContext<InventoryState>({ inv: null, error: null, connected: false });
export const useInventory = () => useContext(InventoryContext);

/** Stream SSE dell'hub: si riconnette se il Mac sparisce e anche se la connessione resta appesa (liveStream.ts). */
export function useInventoryStream(): InventoryState {
  const [state, setState] = useState<InventoryState>({ inv: null, error: null, connected: false });
  useEffect(
    () =>
      liveStream("/api/stream", (es) => {
        es.addEventListener("inventory", (e) => setState({ inv: JSON.parse((e as MessageEvent).data), error: null, connected: true }));
        es.addEventListener("hub-error", (e) => setState((s) => ({ ...s, error: JSON.parse((e as MessageEvent).data).error })));
        es.onerror = () => setState((s) => ({ ...s, connected: false, error: s.inv ? "Mac non raggiungibile, riprovo…" : "Hub non raggiungibile" }));
        es.onopen = () => setState((s) => ({ ...s, connected: true, error: null }));
      }),
    [],
  );
  return state;
}

/** Interroga ogni `everyMs`; error è il messaggio dell'ultimo tentativo fallito. */
export function usePoll<T>(load: () => Promise<T>, everyMs: number, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const d = await loadRef.current();
        if (alive) {
          setData(d);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
      if (alive) timer = setTimeout(tick, everyMs);
    };
    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, error, refresh: () => loadRef.current().then(setData).catch(() => {}) };
}

/** "32s", "5m", "3h", "2g" come l'app ufficiale; date più vecchie per esteso. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}g`;
  return new Date(iso).toLocaleDateString("it-IT", { day: "numeric", month: "short" });
}

/** Ramo, modifiche e porte di ogni progetto, ogni 30 s (l'hub tiene una cache di 20 s). Vuoto se l'hub è vecchio. */
export function useProjectsSummary(): Record<string, ProjectSummary> {
  const { data } = usePoll(() => hub.projectsSummary().then((r) => r.projects, () => ({})), 30_000);
  return data ?? {};
}
