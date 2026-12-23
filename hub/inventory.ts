/**
 * Inventario delle sessioni: `ghostex sessions --json --mobile-summary` letto ogni 5 s, normalizzato
 * con la stessa logica dell'app mobile ufficiale,
 * e spinto ai telefoni collegati solo quando cambia.
 *
 * Ghostex 10.45 manda meno campi di quelli che l'app si aspetta (niente awaitingApproval,
 * pendingQuestionCount, attention.kind): domande e permessi si ricavano allora da programStatus.
 */

import { cli } from "./gx.ts";
import { countSubagents, type SubagentCount } from "./subagents.ts";

// ------------------------------------------------------------------ logica di stato (porting)

export function normalizeStatusToken(value: string): string {
  const n = value.trim().toLowerCase().replace(/[_ ]/g, "-");
  if (n === "needs-attention" || n === "attention-required") return "attention";
  if (n === "active" || n === "busy" || n === "processing") return "working";
  if (n === "sleeping") return "sleep";
  return n;
}

const isActionable = (v: string) => v === "attention" || v === "working" || v === "done" || v === "error";

export function displayStatus(s: { activity: string; status: string; isSleeping: boolean; isLive: boolean }): string {
  if (s.isSleeping && !s.isLive) return "sleep";
  const a = normalizeStatusToken(s.activity);
  const st = normalizeStatusToken(s.status);
  if (isActionable(a)) return a;
  if (isActionable(st)) return st;
  if (!s.isLive && (a === "sleep" || st === "sleep")) return "sleep";
  if (a && a !== "running" && (!s.isLive || a !== "sleep")) return a;
  if (st && st !== "running" && (!s.isLive || st !== "sleep")) return st;
  return "idle";
}

// ------------------------------------------------------------------ modello per il telefono

/** Il pallino della riga, dal più urgente: rosso, rosa, rosso, ambra, blu, grigio. */
export type Indicator = "approval" | "question" | "failed" | "working" | "attention" | "background" | null;

export type Session = {
  id: string;
  projectId: string;
  groupId: string;
  title: string;
  agent: string;
  kind: string;
  /** displayStatus dell'app: sleep, attention, working, done, error, idle… */
  display: string;
  indicator: Indicator;
  /** ti aspetta: permesso, domanda o attenzione non "ha finito" */
  needsYou: boolean;
  /** turno finito e non ancora visto */
  done: boolean;
  /** cosa ti chiede o cosa sta facendo, se Ghostex lo dice */
  note: string | null;
  isLive: boolean;
  isSleeping: boolean;
  isPinned: boolean;
  isParked: boolean;
  tag: string;
  queued: number;
  sendFailed: boolean;
  /** indicator "failed": perché, in due parole; la frase intera è in note */
  problem: string | null;
  lastAt: string;
  createdAt: string;
  attentionAt: string;
  workingSince: string;
  /** coordinatore (un agente che smista il lavoro) o thread di un coordinatore; null per le altre */
  role: "coordinator" | "thread" | null;
  /** per un thread: la sessione del suo coordinatore */
  coordinatorId: string | null;
  /** per un thread: lo stato che gli dà il coordinatore (working, waiting, finished, sleeping, closed, done…) */
  threadState: string | null;
  /** subagenti lanciati da Claude (strumento Agent): quanti al lavoro e quanti in tutto; assente se nessuno */
  subagents?: SubagentCount;
};

export type Project = { id: string; name: string; path: string; /** la cartella personale e "No project", che Ghostex aggiunge da sé */ builtIn?: true };
export type AgentLauncher = { id: string; name: string };

export type Inventory = {
  at: string;
  projects: Project[];
  sessions: Session[];
  agents: AgentLauncher[];
  counts: { needsYou: number; working: number; done: number };
};

type RawProgramStatus = { governs?: boolean; state?: string; kind?: string; message?: string } | null;

export type RawSession = Record<string, unknown> & {
  sessionId: string;
  projectId?: string;
  groupId?: string;
  displayTitle?: string;
  title?: string;
  agent?: string | null;
  agentName?: string;
  kind?: string;
  activity?: string;
  activityState?: string;
  status?: string;
  lifecycleState?: string;
  isLive?: boolean;
  isSleeping?: boolean;
  isPinned?: boolean;
  isParked?: boolean;
  coordinatorRole?: string;
  coordinatorProjectId?: string;
  coordinatorSessionId?: string;
  coordinatorThreadState?: string;
  sessionTag?: string;
  agentSessionId?: string;
  projectPath?: string;
  lastInteractionAt?: string;
  createdAt?: string;
  workingStartedAt?: string;
  sideChatParentSessionId?: string;
  provider?: string;
  programStatus?: RawProgramStatus;
  // campi delle versioni più nuove
  awaitingApproval?: boolean;
  awaitingAnswer?: boolean;
  pendingQuestionCount?: number;
  programStatusFailed?: boolean;
  blockedSince?: string;
  /** perché, in inglese: le frasi sono in Ghostex, presentation/attention_alerts.rs */
  blockedReason?: string;
  stuckSince?: string;
  backgroundWorkDetectedAt?: string;
  attention?: { kind?: string; enteredAt?: string; acknowledged?: boolean };
  queuedPromptCount?: number;
  queuedPromptFailedCount?: number;
  sendFailure?: unknown;
};

const clock = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
};

/** Il pallino rosso di Ghostex: perché l'agente non va avanti, in due parole e in una frase. */
export function problemOf(s: Pick<RawSession, "blockedSince" | "blockedReason" | "stuckSince">): { label: string; note: string } {
  const why = s.blockedReason ?? "";
  if (s.blockedSince) {
    const resets = /resets in ([^)]+)\)/.exec(why)?.[1];
    if (/out of usage|usage limit|quota/i.test(why)) return { label: "Limite finito", note: `ha finito il limite di utilizzo${resets ? `, si libera tra ${resets}` : ""}` };
    if (/sign-?in/i.test(why)) return { label: "Accesso scaduto", note: "l'accesso al suo account non vale più: rifallo sul Mac" };
    if (/memory/i.test(why)) return { label: "Fermato", note: "fermato da Ghostex: il Mac era a corto di memoria" };
    if (/when Ghostex closed/i.test(why)) return { label: "Interrotto", note: "interrotto quando Ghostex si è chiuso" };
    if (/stopped on an error/i.test(why)) return { label: "Errore", note: "fermo su un errore che Ghostex non è riuscito a superare" };
    return { label: "Bloccato", note: why.replace(/^(Blocked|Stopped): /, "") || "si è bloccata" };
  }
  if (s.stuckSince) return { label: "Non si muove", note: `nessuna novità${clock(s.stuckSince) ? ` dalle ${clock(s.stuckSince)}` : " da un po'"}: forse è un comando lungo` };
  return { label: "Errore", note: "l'agente segnala un errore: aprilo per leggerlo" };
}

export function toSession(s: RawSession, caps: { awaitingAnswer?: boolean } = {}): Session {
  const ps = s.programStatus?.governs === false ? null : (s.programStatus ?? null);
  const activity = normalizeStatusToken(String(s.activity ?? s.activityState ?? ""));
  const status = normalizeStatusToken(String(s.status ?? s.lifecycleState ?? ""));
  const isLive = s.isLive ?? true;
  const isSleeping = !!s.isSleeping && !isLive;
  const blocked = ps?.state === "blocked";
  const psKind = ps?.kind ?? "";
  const psMsg = (ps?.message ?? "").replace(/^answer:\s*/, "");

  const awaitingApproval = !!s.awaitingApproval || (blocked && (psKind === "permission" || psKind === "approval"));
  const hasQuestion =
    (s.pendingQuestionCount ?? 0) > 0 || (!!caps.awaitingAnswer && !!s.awaitingAnswer) || (blocked && psKind === "question");
  const attentionKind = s.attention?.kind ?? (activity === "attention" && ps?.state === "done" ? "finished" : "");
  const failed =
    !!s.blockedSince ||
    !!s.stuckSince ||
    (activity === "attention" && (!!s.programStatusFailed || ps?.state === "error"));
  const background = !!s.backgroundWorkDetectedAt;

  let indicator: Indicator = null;
  if (awaitingApproval) indicator = "approval";
  else if (hasQuestion) indicator = "question";
  else if (failed) indicator = "failed";
  else if (activity === "working") indicator = "working";
  else if (activity === "attention" || blocked) indicator = "attention";
  else if (background) indicator = "background";

  // Come waitsForUser dell'app; in più una sessione bloccata (dialogo aperto, pausa) ti aspetta comunque
  const needsYou = awaitingApproval || hasQuestion || (activity === "attention" && attentionKind !== "finished") || blocked;
  const done = activity === "attention" && attentionKind === "finished" && !needsYou;

  let note: string | null = null;
  if (awaitingApproval) note = psMsg ? `chiede il permesso: ${psMsg}` : "chiede il permesso";
  else if (hasQuestion) note = psMsg ? `ti chiede: ${psMsg}` : "ti chiede qualcosa";
  else if (blocked) note = psMsg && psMsg !== "dialog open" ? psMsg : "in attesa sul Mac";
  else if (failed) note = problemOf(s).note;
  else if (done) note = "ha finito";
  else if (activity === "working") note = psMsg || null;

  return {
    id: s.sessionId,
    projectId: s.projectId ?? "",
    groupId: s.groupId ?? "",
    title: String(s.displayTitle || s.title || "").replace(/^∗\s*/, ""),
    agent: s.agent ?? "",
    kind: s.kind ?? (s.agent ? "agent" : "terminal"),
    display: displayStatus({ activity, status, isSleeping, isLive }),
    indicator,
    needsYou,
    done,
    note,
    isLive,
    isSleeping,
    isPinned: !!s.isPinned,
    isParked: !!s.isParked,
    tag: s.sessionTag ?? "",
    queued: s.queuedPromptCount ?? 0,
    sendFailed: !!s.sendFailure || (s.queuedPromptFailedCount ?? 0) > 0,
    problem: indicator === "failed" ? problemOf(s).label : null,
    lastAt: s.lastInteractionAt ?? "",
    createdAt: s.createdAt ?? "",
    attentionAt: s.attention?.enteredAt ?? "",
    workingSince: s.workingStartedAt ?? "",
    role: s.coordinatorRole === "coordinator" ? "coordinator" : s.coordinatorRole === "thread" ? "thread" : null,
    coordinatorId: s.coordinatorRole === "thread" ? (s.coordinatorSessionId ?? null) : null,
    threadState: s.coordinatorRole === "thread" ? (s.coordinatorThreadState ?? null) : null,
  };
}

const NEW_SESSION_MS = 10 * 60_000;
const priority = (s: Session) => (s.display === "attention" ? 2 : s.display === "working" ? 1 : 0);

/** compareForSidebarOrder semplificato: fissate, nuove (<10 min), attenzione > lavoro > altro, recenti; parcheggiate in fondo. */
export function sortForSidebar(list: Session[], now = Date.now()): Session[] {
  const isNew = (s: Session) => now - Date.parse(s.createdAt || "0") < NEW_SESSION_MS;
  return [...list].sort((a, b) => {
    if (a.isParked !== b.isParked) return a.isParked ? 1 : -1;
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (isNew(a) !== isNew(b)) return isNew(a) ? -1 : 1;
    if (isNew(a) && isNew(b)) return b.createdAt.localeCompare(a.createdAt);
    return priority(b) - priority(a) || b.lastAt.localeCompare(a.lastAt);
  });
}

/** Una sessione è impegnata (i suoi subagenti possono stare zitti a lungo dentro un comando): lavora o aspetta te. */
const busy = (s: Session) => s.indicator === "working" || s.indicator === "background" || s.indicator === "approval" || s.indicator === "question";

/** subagents: conta i subagenti di una sessione di Claude (subagents.ts); nelle prove non c'è. */
export function buildInventory(
  raw: {
    sessions?: RawSession[];
    projects?: { projectId: string; name?: string; path?: string; isHome?: boolean; isNoProject?: boolean }[];
    agents?: { agentId?: string; id?: string; name?: string }[];
    capabilities?: { awaitingAnswer?: boolean };
  },
  subagents?: (agentSessionId: string, projectPath: string, busy: boolean) => SubagentCount | null,
): Inventory {
  const sessions = sortForSidebar(
    (raw.sessions ?? [])
      .filter((s) => !s.sideChatParentSessionId && (!s.provider || s.provider === "zmx"))
      .map((r) => {
        const s = toSession(r, raw.capabilities);
        const n = subagents && r.agentSessionId && s.agent === "claude" ? subagents(r.agentSessionId, r.projectPath ?? "", busy(s)) : null;
        if (n) s.subagents = n;
        return s;
      }),
  );
  return {
    at: new Date().toISOString(),
    projects: (raw.projects ?? []).map((p) => ({ id: p.projectId, name: p.name ?? p.projectId, path: p.path ?? "", ...(p.isHome || p.isNoProject ? { builtIn: true as const } : {}) })),
    sessions,
    agents: (raw.agents ?? []).map((a) => ({ id: a.agentId ?? a.id ?? "", name: a.name ?? a.agentId ?? "" })).filter((a) => a.id),
    counts: {
      needsYou: sessions.filter((s) => s.needsYou).length,
      working: sessions.filter((s) => s.indicator === "working").length,
      done: sessions.filter((s) => s.done).length,
    },
  };
}

// ------------------------------------------------------------------ polling e abbonati

type Listener = (inv: Inventory) => void;
const listeners = new Set<Listener>();
let current: Inventory | null = null;
let lastFingerprint = "";
let lastError: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

let refs = new Map<string, { agentSessionId: string; projectPath: string }>();

export const inventoryError = () => lastError;

/** La conversazione di Claude dietro una sessione di Ghostex (per leggerne i subagenti). */
export const agentRef = (sessionId: string) => refs.get(sessionId) ?? null;

/** Le domande lasciate da un agente in Needs you, per sessione: si rileggono al massimo ogni 30 s. */
const asks = new Map<string, { at: number; text: string | null }>();

/** Il titolo della prima cosa che l'agente ti chiede (`ghostex needs-you list`), o null se non si sa. */
async function askOf(id: string): Promise<string | null> {
  const c = asks.get(id);
  if (c && Date.now() - c.at < 30_000) return c.text;
  let text = c?.text ?? null;
  try {
    const out = await cli(["needs-you", "list", "--session", id], 4_000);
    text = out.match(/^\s*Q\d+\s+(.+)$/m)?.[1].trim() ?? null;
  } catch {
    /* Ghostex non risponde: resta quello di prima */
  }
  asks.set(id, { at: Date.now(), text });
  return text;
}

export async function refreshInventory(): Promise<Inventory> {
  const out = await cli(["sessions", "--json", "--mobile-summary"]);
  const raw = JSON.parse(out.slice(out.indexOf("{"))) as Parameters<typeof buildInventory>[0];
  const next = buildInventory(raw, countSubagents);
  // «ti chiede qualcosa» non dice cosa: se l'agente l'ha lasciato in Needs you, si legge il titolo
  for (const s of next.sessions) {
    if (s.note !== "ti chiede qualcosa") continue;
    const q = await askOf(s.id);
    if (q) s.note = `ti chiede: ${q}`;
  }
  // L'output stesso, più i subagenti (che Ghostex non vede) e le domande lette, è il fingerprint: se non cambia, niente da spingere
  const fingerprint = out + JSON.stringify(next.sessions.map((s) => [s.subagents ?? 0, s.note]));
  refs = new Map((raw.sessions ?? []).filter((s) => s.agentSessionId).map((s) => [s.sessionId, { agentSessionId: s.agentSessionId!, projectPath: s.projectPath ?? "" }]));
  if (fingerprint === lastFingerprint && current) return current;
  lastFingerprint = fingerprint;
  current = next;
  for (const l of listeners) l(current);
  return current;
}

export async function inventory(): Promise<Inventory> {
  return current ?? refreshInventory();
}

export function onInventory(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function startInventoryPolling(everyMs = 5_000) {
  if (timer) return;
  const tick = async () => {
    try {
      await refreshInventory();
      lastError = null;
    } catch (e) {
      lastError = (e as Error).message;
    }
    timer = setTimeout(tick, everyMs);
  };
  tick();
}
