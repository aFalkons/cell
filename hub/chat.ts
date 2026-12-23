/**
 * Chat di una sessione: `ghostex read-session-chat … --history-mode detail --json` trasformato in
 * elementi pronti da disegnare.
 *
 * Aggiornamenti live: con `fingerprint` l'hub aspetta fino a 12 s una novità (--wait-ms; la CLI stessa smette di aspettare gxserver dopo 15 s), così il
 * telefono richiede subito dopo ogni risposta e vede i cambiamenti appena succedono.
 */

import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { answerMessage, type Form, type FormAnswer, markSent, openForm, readReply, readUser } from "./forms.ts";
import { BadRequest, cli, cliJson, gx } from "./gx.ts";
import { subagentIdsByToolUse } from "./subagents.ts";

// ------------------------------------------------------------------ formato grezzo

type RawBlock = {
  type: string;
  text?: string;
  name?: string;
  input?: unknown;
  callId?: string;
  output?: unknown;
  isError?: boolean;
  patch?: RawPatch;
  path?: string;
  url?: string;
  alt?: string;
};
type RawPatch = { created?: boolean; hunks?: { oldStart?: number; newStart?: number; heading?: string; lines?: string[] }[] };
type RawMessage = { id: string; role: string; blocks?: RawBlock[]; timestamp?: number | string | null; source?: string; queued?: boolean };
type RawQuestion = { question?: string; header?: string; multiSelect?: boolean; options?: { label?: string; description?: string }[] };
type RawPrompt = { kind: "question"; questions?: RawQuestion[]; toolUseId?: string } | { kind: "approval"; summary?: string; tool?: string; toolUseId?: string };
type RawNotice = {
  kind?: string;
  title?: string;
  detail?: string;
  severity?: string;
  choices?: { index?: number; label?: string; number?: number; selected?: boolean }[];
  permissionRequest?: { source?: string; subject?: string; content?: string; question?: string } | null;
};
type RawQueueItem = { id: string; text?: string; state?: string; createdAt?: string };

type RawChat = {
  fingerprint?: string;
  working?: boolean;
  status?: string;
  hasMore?: boolean;
  beforeOffset?: number;
  lifecycle?: { state?: string; timestamp?: number } | null;
  prompt?: RawPrompt | null;
  terminalNotice?: RawNotice | null;
  queue?: RawQueueItem[];
  agent?: string;
  sessionAgentId?: string;
  /** l'id della conversazione di Claude (il nome del suo transcript): da qui si trovano i subagenti */
  agentSessionId?: string;
  selectedOptions?: {
    model?: { label?: string; value?: string };
    effort?: { label?: string; value?: string };
    mode?: { label?: string; value?: string };
    fast?: boolean;
    contextUsage?: { usedPercentage?: number; usedTokens?: number; windowSize?: number };
    claudeStatus?: {
      cost?: { totalUsd?: number; durationMs?: number; apiDurationMs?: number; linesAdded?: number; linesRemoved?: number };
      rateLimits?: Record<string, { usedPercentage?: number; resetsAt?: number } | undefined>;
      promptCache?: { warm?: boolean; ttl?: string; expiresAt?: number; hitRatio?: number };
    };
  };
  agentFleet?: {
    agents?: { id: string; name?: string; status?: string; model?: string; effort?: string; task?: string; elapsedSeconds?: number; startedAt?: number }[];
    stale?: boolean;
  } | null;
  unavailableModes?: { value: string; why?: string }[];
  secretRequests?: { id: string; label?: string; reason?: string; placeholder?: string; status?: string; expiresAtMs?: number; acceptsReference?: boolean }[];
  apiRetry?: { attempt?: number; retryInMs?: number; message?: string } | null;
  messages?: RawMessage[];
};

// ------------------------------------------------------------------ elementi per il telefono

export type Hunk = { oldStart: number; newStart: number; heading: string; lines: string[] };
export type Item =
  | { kind: "user"; id: string; at: number | null; text: string; fromAgent?: string }
  | { kind: "assistant"; id: string; at: number | null; text: string }
  | { kind: "reasoning"; id: string; at: number | null; text: string }
  | {
      kind: "tool";
      id: string;
      at: number | null;
      name: string;
      summary: string;
      input: string;
      output: string | null;
      isError: boolean;
      done: boolean;
      patch: { created: boolean; hunks: Hunk[] } | null;
      /** chiamata Agent/Task: il subagente che ha lanciato (per aprirne la conversazione) */
      agentId?: string;
    }
  | { kind: "image"; id: string; at: number | null; path: string; alt: string };

export type Question = { question: string; header: string; multiSelect: boolean; options: { label: string; description: string }[] };
export type Pending = { kind: "question"; questions: Question[] } | { kind: "approval"; tool: string; detail: string } | ({ kind: "form" } & Form);

export type ChatDoc = {
  fingerprint: string;
  working: boolean;
  status: string;
  hasMore: boolean;
  beforeOffset: number | null;
  workingSince: number | null;
  pending: Pending | null;
  /** avviso del terminale; choices = righe del permesso di Claude (index da passare a terminalChoice, da 0) */
  notice: {
    kind: string;
    title: string;
    detail: string;
    choices: { index: number; label: string }[];
    permission: { source: string; subject: string; content: string; question: string } | null;
  } | null;
  queue: { id: string; text: string; state: string }[];
  agent: string;
  /** etichette per la testata (model, effort, mode) e valori per il menu (…Value) */
  options: { model: string; effort: string; mode: string; modelValue: string; effortValue: string; modeValue: string; fast: boolean };
  context: { percent: number; used: number; window: number } | null;
  stats: {
    costUsd: number | null;
    durationMs: number | null;
    apiDurationMs: number | null;
    linesAdded: number | null;
    linesRemoved: number | null;
    limits: { name: string; percent: number; resetsAt: number | null }[];
    cache: { warm: boolean; ttl: string; expiresAt: number | null; hitRatio: number | null } | null;
  } | null;
  /** subagenti in corso (agentFleet) */
  fleet: { id: string; name: string; status: string; model: string; effort: string; task: string; elapsedSeconds: number }[];
  unavailableModes: { value: string; why: string }[];
  /** richieste di un segreto in attesa (ghostex secret request): il valore non passa mai dalla chat */
  secretRequests: { id: string; label: string; reason: string; placeholder: string; expiresAt: number | null; acceptsReference: boolean }[];
  apiRetry: string | null;
  items: Item[];
};

const MAX_TEXT = 4_000;
const MAX_PATCH_LINES = 600;
const clip = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} caratteri in più)` : s);
const at = (t: RawMessage["timestamp"]) => (t == null ? null : typeof t === "number" ? t : Date.parse(t) || null);
const asText = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v, null, 2));

/** Riassunto di una chiamata: il comando di Bash, il file di Edit/Read/Write, l'URL… */
export function summarize(name: string, input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const o = input as Record<string, unknown>;
  const v = o.description && name === "Bash" ? o.command : (o.command ?? o.file_path ?? o.path ?? o.url ?? o.pattern ?? o.query ?? o.description ?? o.prompt);
  return String(v ?? "").split("\n")[0].slice(0, 200);
}

/** I messaggi che un altro agente manda via Ghostex portano in coda la firma "Message from another agent". */
export function splitAgentFooter(text: string): { text: string; fromAgent?: string } {
  // A volte Ghostex mette il blocco in testa: intestazione, riga vuota, poi il messaggio
  if (text.startsWith("Message from another agent\n")) {
    const end = text.indexOf("\n\n");
    const head = end < 0 ? text : text.slice(0, end);
    const from = head.match(/\nSession: (.+)/)?.[1];
    return { text: end < 0 ? "" : text.slice(end + 2).trim(), fromAgent: from ?? "un altro agente" };
  }
  const i = text.indexOf("\n\nMessage from another agent\n");
  if (i < 0) return { text };
  const from = text.slice(i).match(/\nSession: (.+)/)?.[1];
  return { text: text.slice(0, i), fromAgent: from ?? "un altro agente" };
}

function toPatch(p: RawPatch | undefined): { created: boolean; hunks: Hunk[] } | null {
  if (!p) return null;
  let budget = MAX_PATCH_LINES;
  const hunks: Hunk[] = [];
  for (const h of p.hunks ?? []) {
    if (budget <= 0) break;
    const lines = (h.lines ?? []).slice(0, budget);
    budget -= lines.length;
    hunks.push({ oldStart: h.oldStart ?? 0, newStart: h.newStart ?? 0, heading: h.heading ?? "", lines });
  }
  return { created: !!p.created, hunks };
}

const SUBAGENT_TOOLS = new Set(["Agent", "Task"]);
/** Il risultato di una chiamata Agent finisce con "agentId: a1b2…" (anche quando parte in sottofondo). */
const AGENT_ID = /agentId: ([\w-]{6,80})/;

/** byToolUse: toolUseId → id del subagente, per le chiamate Agent ancora senza risultato (subagents.ts). */
export function toItems(messages: RawMessage[], byToolUse?: Map<string, string>): Item[] {
  const items: Item[] = [];
  const tools = new Map<string, Extract<Item, { kind: "tool" }>>();
  for (const m of messages) {
    for (const [i, b] of (m.blocks ?? []).entries()) {
      const id = `${m.id}:${i}`;
      const t = at(m.timestamp);
      if (b.type === "text" && b.text) {
        const raw = m.role === "user" ? readUser(b.text.trim()) : m.role === "assistant" ? readReply(b.text.trim()).text : b.text.trim();
        if (!raw || raw.startsWith("<")) continue; // righe tecniche della CLI (<local-command-stdout>, <system-reminder>…)
        if (m.role === "user") items.push({ kind: "user", id, at: t, ...splitAgentFooter(raw) });
        else if (m.role === "reasoning") items.push({ kind: "reasoning", id, at: t, text: raw });
        else items.push({ kind: "assistant", id, at: t, text: raw });
      } else if (b.type === "tool-call" && b.name) {
        const item: Extract<Item, { kind: "tool" }> = {
          kind: "tool",
          id,
          at: t,
          name: b.name,
          summary: summarize(b.name, b.input),
          input: clip(asText(b.input), 3_000),
          output: null,
          isError: false,
          done: false,
          patch: null,
        };
        if (SUBAGENT_TOOLS.has(b.name) && b.callId && byToolUse?.has(b.callId)) item.agentId = byToolUse.get(b.callId);
        items.push(item);
        if (b.callId) tools.set(b.callId, item);
      } else if (b.type === "tool-result") {
        const call = b.callId ? tools.get(b.callId) : undefined;
        if (!call) continue;
        call.done = true;
        call.isError = !!b.isError;
        const out = asText(b.output);
        // prima di tagliare il testo: l'id sta in fondo, dopo il resoconto del subagente
        if (SUBAGENT_TOOLS.has(call.name) && !call.agentId) call.agentId = out.match(AGENT_ID)?.[1];
        call.output = clip(out);
        call.patch = toPatch(b.patch);
      } else if (b.type === "image-ref" && (b.path || b.url)) {
        items.push({ kind: "image", id, at: t, path: b.path ?? b.url ?? "", alt: b.alt ?? "" });
      }
    }
  }
  return items;
}

export function toPending(p: RawPrompt | null | undefined): Pending | null {
  if (!p) return null;
  if (p.kind === "question") {
    return {
      kind: "question",
      questions: (p.questions ?? []).map((q) => ({
        question: q.question ?? "",
        header: q.header ?? "",
        multiSelect: !!q.multiSelect,
        options: (q.options ?? []).map((o) => ({ label: o.label ?? "", description: o.description ?? "" })),
      })),
    };
  }
  if (p.kind === "approval") return { kind: "approval", tool: p.tool ?? "", detail: p.summary ?? "" };
  return null;
}

/** Una domanda scritta nel testo di una risposta (forms.ts) e non ancora chiusa; le risposte in coda contano come date. */
function writtenForm(d: RawChat): Pending | null {
  const said = (m: RawMessage) => (m.blocks ?? []).flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n\n");
  const form = openForm([...(d.messages ?? []).map((m) => ({ role: m.role, text: said(m) })), ...(d.queue ?? []).map((q) => ({ role: "user", text: q.text ?? "" }))]);
  return form && { kind: "form", ...form };
}

export function toDoc(d: RawChat, byToolUse?: Map<string, string>): ChatDoc {
  const n = d.terminalNotice;
  const so = d.selectedOptions ?? {};
  const pick = (o?: { label?: string; value?: string }) => ({ label: o?.label ?? o?.value ?? "", value: o?.value ?? "" });
  const [model, effort, mode] = [pick(so.model), pick(so.effort), pick(so.mode)];
  const cu = so.contextUsage;
  const cs = so.claudeStatus;
  return {
    fingerprint: d.fingerprint ?? "",
    working: !!d.working,
    status: d.status ?? "",
    hasMore: !!d.hasMore,
    beforeOffset: d.beforeOffset ?? null,
    workingSince: d.lifecycle?.state === "working" ? (d.lifecycle.timestamp ?? null) : null,
    pending: toPending(d.prompt) ?? writtenForm(d),
    notice: n
      ? {
          kind: n.kind ?? "",
          title: n.title ?? "",
          detail: n.detail ?? "",
          choices: (n.choices ?? []).map((c, i) => ({ index: c.index ?? i, label: c.label ?? `Opzione ${c.number ?? i + 1}` })),
          permission: n.permissionRequest
            ? {
                source: n.permissionRequest.source ?? "",
                subject: n.permissionRequest.subject ?? "",
                content: n.permissionRequest.content ?? "",
                question: n.permissionRequest.question ?? "",
              }
            : null,
        }
      : null,
    queue: (d.queue ?? []).map((q) => ({ id: q.id, text: readUser(splitAgentFooter(q.text ?? "").text), state: q.state ?? "queued" })),
    agent: d.sessionAgentId ?? d.agent ?? "",
    options: { model: model.label, effort: effort.label, mode: mode.label, modelValue: model.value, effortValue: effort.value, modeValue: mode.value, fast: !!so.fast },
    context: cu?.usedPercentage != null ? { percent: cu.usedPercentage, used: cu.usedTokens ?? 0, window: cu.windowSize ?? 0 } : null,
    stats: cs
      ? {
          costUsd: cs.cost?.totalUsd ?? null,
          durationMs: cs.cost?.durationMs ?? null,
          apiDurationMs: cs.cost?.apiDurationMs ?? null,
          linesAdded: cs.cost?.linesAdded ?? null,
          linesRemoved: cs.cost?.linesRemoved ?? null,
          limits: Object.entries(cs.rateLimits ?? {})
            .filter(([, v]) => v?.usedPercentage != null)
            .map(([name, v]) => ({ name, percent: v!.usedPercentage!, resetsAt: v!.resetsAt ?? null })),
          cache: cs.promptCache
            ? { warm: !!cs.promptCache.warm, ttl: cs.promptCache.ttl ?? "", expiresAt: cs.promptCache.expiresAt ?? null, hitRatio: cs.promptCache.hitRatio ?? null }
            : null,
        }
      : null,
    fleet: d.agentFleet?.stale
      ? []
      : (d.agentFleet?.agents ?? []).map((a) => ({
          id: a.id,
          name: a.name ?? "subagente",
          status: a.status ?? "",
          model: a.model ?? "",
          effort: a.effort ?? "",
          task: a.task ?? "",
          elapsedSeconds: a.elapsedSeconds ?? 0,
        })),
    unavailableModes: (d.unavailableModes ?? []).map((m) => ({ value: m.value, why: m.why ?? "" })),
    secretRequests: (d.secretRequests ?? [])
      .filter((r) => r.status === "pending" && (!r.expiresAtMs || r.expiresAtMs > Date.now()))
      .map((r) => ({
        id: r.id,
        label: r.label ?? "Segreto",
        reason: r.reason ?? "",
        placeholder: r.placeholder ?? "",
        expiresAt: r.expiresAtMs ?? null,
        acceptsReference: !!r.acceptsReference,
      })),
    apiRetry: d.apiRetry ? (d.apiRetry.message ?? "l'API ha dato errore, riprovo…") : null,
    items: toItems(d.messages ?? [], byToolUse),
  };
}

/** Per le chiamate Agent senza risultato (subagente ancora al lavoro) l'id si trova nei file di Claude. */
function withSubagents(d: RawChat, agentSessionId = d.agentSessionId): ChatDoc {
  const calls = (d.messages ?? []).some((m) => m.blocks?.some((b) => b.type === "tool-call" && SUBAGENT_TOOLS.has(b.name ?? "")));
  return toDoc(d, calls && agentSessionId ? subagentIdsByToolUse(agentSessionId) : undefined);
}

// ------------------------------------------------------------------ letture e azioni

/**
 * parentAgentSessionId: per il transcript di un subagente, la conversazione di Claude della sessione (i
 * subagenti dei subagenti stanno nella stessa cartella).
 */
export async function readChat(
  id: string,
  opts: { fingerprint?: string; before?: number; limit?: number; subagent?: string; parentAgentSessionId?: string } = {},
): Promise<ChatDoc> {
  const args = ["read-session-chat", id, "--limit", String(opts.limit ?? 60), "--history-mode", "detail", "--json"];
  // Il transcript di un subagente: niente long-poll (vale solo per la chat principale)
  if (opts.subagent) {
    if (!/^[\w.-]{1,64}$/.test(opts.subagent)) throw new BadRequest("subagente non valido");
    args.push(`--subagent=${opts.subagent}`);
    if (opts.before != null) args.push("--before-offset", String(opts.before));
    return withSubagents(await cliJson<RawChat>(args, 40_000), opts.parentAgentSessionId);
  }
  if (opts.before != null) args.push("--before-offset", String(opts.before));
  else if (opts.fingerprint) args.push("--wait-ms", "12000", "--fingerprint", opts.fingerprint);
  return withSubagents(await cliJson<RawChat>(args, 40_000));
}

/**
 * Ricerca in tutta la conversazione (`read-session-chat --grep`): testo semplice senza distinzione di maiuscole,
 * `a|b` per alternative. Solo i tuoi messaggi e le risposte, i più recenti 60 risultati.
 */
export async function searchChat(id: string, query: string) {
  const q = query.trim();
  if (!q) throw new BadRequest("cosa cerco?");
  if (q.length > 200) throw new BadRequest("ricerca troppo lunga");
  const d = await cliJson<{ matches?: number; totalMessages?: number; messages?: (RawMessage & { match?: boolean })[] }>(
    ["read-session-chat", id, `--grep=${q}`, "--role", "user,assistant", "--context", "0", "--last", "60", "--format", "json"],
    60_000,
  );
  const results = (d.messages ?? [])
    .filter((m) => m.match)
    .map((m) => {
      const raw = (m.blocks ?? [])
        .filter((b) => b.type === "text" && b.text)
        .map((b) => b.text!.trim())
        .join("\n\n");
      const { text, fromAgent } = m.role === "user" ? splitAgentFooter(readUser(raw)) : { text: readReply(raw).text, fromAgent: undefined };
      return { id: m.id, role: m.role === "user" ? ("user" as const) : ("assistant" as const), at: at(m.timestamp), text: clip(text), fromAgent };
    })
    .filter((r) => r.text && !r.text.startsWith("<"))
    .reverse(); // i più recenti in alto
  return { query: q, matches: d.matches ?? results.length, total: d.totalMessages ?? null, results };
}

// ------------------------------------------------------------------ Catch me up e nota di sessione

/** Funzione spenta sul Mac: quale impostazione la accende (l'utente decide dal telefono). */
export type Off = { off: true; message: string; setting: { key: string; value: boolean } };
const offFor = (e: unknown, key: string, value: boolean): Off | null => {
  const message = e instanceof Error ? e.message : String(e);
  return /is off|turned off/i.test(message) ? { off: true, message: message.replace(/^[^:]*: /, ""), setting: { key, value } } : null;
};

/** Il riassunto "Catch me up" (gxserver catchUpSession): markdown su dove sta la sessione. */
export async function catchUp(projectId: string, sessionId: string, refresh: boolean) {
  try {
    const r = await gx<Record<string, unknown>>("catchUpSession", { projectId, sessionId, ...(refresh ? { refresh: true } : {}) }, 120_000);
    const pick = (o: unknown): string | null => {
      if (typeof o === "string") return o;
      if (!o || typeof o !== "object") return null;
      const x = o as Record<string, unknown>;
      for (const k of ["markdown", "summary", "text", "content", "body"]) if (typeof x[k] === "string" && x[k]) return x[k] as string;
      for (const k of ["catchUp", "result", "card"]) {
        const inner = pick(x[k]);
        if (inner) return inner;
      }
      return null;
    };
    return { text: pick(r) ?? "```json\n" + JSON.stringify(r, null, 2).slice(0, 4000) + "\n```" };
  } catch (e) {
    const off = offFor(e, "chatCatchMeUp", true);
    if (off) return off;
    throw e;
  }
}

export async function readNote(projectId: string, sessionId: string) {
  try {
    const r = await cliJson<{ note?: string; text?: string }>(["session-note", "read", "--session-id", sessionId, "--project-id", projectId, "--json"]);
    return { note: r.note ?? r.text ?? "" };
  } catch (e) {
    const off = offFor(e, "sessionNotesHidden", false);
    if (off) return off;
    throw e;
  }
}

export async function saveNote(projectId: string, sessionId: string, note: unknown) {
  const n = String(note ?? "");
  if (n.length > 4000) throw new BadRequest("nota troppo lunga");
  await cliJson(["session-note", "save", "--session-id", sessionId, "--project-id", projectId, `--note=${n}`, "--json"]);
  return { note: n };
}

const text = (v: unknown) => {
  const s = String(v ?? "").trim();
  if (!s) throw new BadRequest("testo vuoto");
  return s;
};
const promptId = (v: unknown) => {
  const s = String(v ?? "");
  if (!/^[\w-]+$/.test(s)) throw new BadRequest("prompt non valido");
  return s;
};

// ------------------------------------------------------------------ allegati

export type Attachment = { path: string; kind: "Image" | "Video" | "Audio" | "PDF" | "File" };

const MAX_ATTACHMENT = 25 * 1024 * 1024;
const ghostexHome = () => process.env.GHOSTEX_HOME ?? (process.env.XDG_DATA_HOME ? join(process.env.XDG_DATA_HOME, "ghostex") : join(homedir(), ".local/share/ghostex"));

export function attachmentKind(mime: string, name: string): Attachment["kind"] {
  if (mime.startsWith("image/")) return "Image";
  if (mime.startsWith("video/")) return "Video";
  if (mime.startsWith("audio/")) return "Audio";
  if (mime === "application/pdf" || name.toLowerCase().endsWith(".pdf")) return "PDF";
  return "File";
}

/** Nome del file come l'app ufficiale: immagini `<ms>.<ext>` in i/, altri file `<ms>-<nome pulito>` in f/. */
export function attachmentName(kind: Attachment["kind"], name: string, now = Date.now()): string {
  if (kind === "Image") return `${now}${extname(name).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".png"}`;
  const clean = name.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 80) || "attachment.bin";
  return `${now}-${clean}`;
}

/** Salva un allegato del telefono nella cartella dati di Ghostex; l'agente lo leggerà da lì. */
export function saveAttachment(b: Record<string, unknown>): Attachment {
  const name = String(b.name ?? "allegato");
  const mime = String(b.mime ?? "");
  const data = Buffer.from(String(b.data ?? ""), "base64");
  if (!data.length) throw new BadRequest("allegato vuoto");
  if (data.length > MAX_ATTACHMENT) throw new BadRequest("allegato troppo grande (massimo 25 MB)");
  const kind = attachmentKind(mime, name);
  const dir = join(ghostexHome(), kind === "Image" ? "i" : "f");
  mkdirSync(dir, { recursive: true });
  const base = attachmentName(kind, name);
  let path = join(dir, base);
  for (let n = 2; existsSync(path) && n < 100; n++) path = join(dir, base.replace(/(\.[^.]*)?$/, `-${n}$1`));
  writeFileSync(path, data, { mode: 0o600 });
  return { path, kind };
}

/** Un allegato da mostrare al telefono: solo dentro le cartelle i/ e f/ di Ghostex (niente altri file del Mac). */
export function attachmentFile(path: string): string | null {
  try {
    // i percorsi veri: un collegamento messo lì dentro non porta fuori
    const real = realpathSync(resolve(path));
    const home = realpathSync(ghostexHome());
    return real.startsWith(join(home, "i") + "/") || real.startsWith(join(home, "f") + "/") ? real : null;
  } catch {
    return null; // non esiste
  }
}

/** Il testo del messaggio con i riferimenti agli allegati, numerati come fa Ghostex: [Image #1](/percorso). */
export function withAttachments(text: string, files: Attachment[]): string {
  const refs = files.map((f, i) => `[${f.kind} #${i + 1}](${f.path})`);
  return [text, ...refs].filter(Boolean).join("\n");
}

/**
 * Invio: subito, in coda (dopo il turno) o interrompendo il turno in corso. Con allegati si passa
 * dall'API HTTP di gxserver, che accetta imagePaths (la CLI accetta solo testo).
 */
export async function sendMessage(id: string, b: Record<string, unknown>, projectId?: string) {
  const files = (Array.isArray(b.attachments) ? b.attachments : []) as Attachment[];
  if (files.some((f) => typeof f?.path !== "string" || !attachmentFile(f.path))) throw new BadRequest("allegato non valido");
  const t = files.length ? withAttachments(String(b.text ?? "").trim(), files) : text(b.text);
  if (b.mode === "interrupt") await cli(["interrupt-session-chat", id]).catch(() => {});
  if (files.length) {
    if (!projectId) throw new BadRequest("progetto della sessione sconosciuto");
    const method = b.mode === "queue" ? "queueSessionChatPrompt" : "sendSessionChatMessage";
    const imagePaths = files.filter((f) => f.kind === "Image").map((f) => f.path);
    return gx(method, { projectId, sessionId: id, text: t, imagePaths, sendRequestId: crypto.randomUUID() });
  }
  if (b.mode === "queue") return cli(["queue-session-chat-prompt", id, t]);
  return cli(["send-session-chat-message", id, t]);
}

/** Risposta a una domanda scritta nella chat: la si rilegge adesso, così non si risponde a una già chiusa. */
export async function answerForm(id: string, b: { id?: unknown; selections?: unknown }) {
  const { pending } = await readChat(id);
  if (pending?.kind !== "form" || pending.id !== b.id) throw new BadRequest("questa domanda non aspetta più una risposta");
  const r = await cli(["send-session-chat-message", id, answerMessage(pending, b.selections as FormAnswer[])]);
  markSent(pending.id);
  return r;
}

export const queueActions: Record<string, (id: string, b: Record<string, unknown>) => Promise<unknown>> = {
  edit: (id, b) => cli(["update-session-chat-queued-prompt", id, "--prompt-id", promptId(b.promptId), "--text", text(b.text)]),
  delete: (id, b) => cli(["remove-session-chat-queued-prompt", id, "--prompt-id", promptId(b.promptId), "--json"]),
  send: (id, b) => cli(["send-session-chat-queued-prompt", id, "--prompt-id", promptId(b.promptId)]),
};
