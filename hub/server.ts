#!/usr/bin/env bun
/**
 * hub — il ponte tra il telefono e Ghostex sul Mac.
 *
 * Fa sul Mac, in locale, quello che l'app mobile ufficiale fa via SSH: comandi `ghostex …` e API
 * di gxserver. Serve anche l'interfaccia compilata (shell/web/dist).
 *
 * Chi può entrare lo decide hub/access.ts: solo via Tailscale o dal Mac stesso, e solo dispositivi collegati con un
 * codice. Per l'iPad c'è anche https su :8443 col certificato di Tailscale (hub/tls.ts), stesso handler.
 */

import type { ServerWebSocket } from "bun";
import { existsSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, normalize, resolve } from "node:path";
import { CONFIG, macLanguage } from "./paths.ts";
import { BadRequest, CliError, Unsupported, cli, cliJson, flag, gx, run } from "./gx.ts";
import { agentRef, inventory, inventoryError, onInventory, refreshInventory, startInventoryPolling, type Inventory } from "./inventory.ts";
import { listSubagents } from "./subagents.ts";
import { answerForm, attachmentFile, catchUp, queueActions, readChat, readNote, saveAttachment, saveNote, searchChat, sendMessage } from "./chat.ts";
import { Notifier } from "./notify.ts";
import { initialSize, terminalSocket, type TermData } from "./terminal.ts";
import { voiceSocket, type VoiceData } from "./voice.ts";
import { gitChanges, keepPreviews, listFiles, listPorts, openPreview, projectsSummary, rawFile, readFile, reopenPreviews, searchFiles, setPreviewTls } from "./project.ts";
import { modelMenu, modelPlan } from "./models.ts";
import { listSettings, resetSetting, setSetting } from "./settings.ts";
import { cancelScheduled, listScheduled, schedule, startScheduler } from "./scheduled.ts";
import { countTurns, exportTranscript, handoff } from "./export.ts";
import { coordinatorOptions, coordinatorStatus, createCoordinator, threadAction } from "./coordinator.ts";
import * as git from "./git.ts";
import { agentTypes } from "./agentTypes.ts";
import { addProject, browseDirectories, launchPrompt, promptText, searchPrompts, togglePromptFavorite } from "./find.ts";
import { suggest } from "./suggest.ts";
import { syncRequest } from "./agenda.ts";
import { dayWork, diarySync } from "./diary.ts";
import { Conflict, saveFile } from "./edit.ts";
import { mediaApi } from "./media.ts";
import { deckApi } from "./deck.ts";
import { statusApi } from "./status.ts";
import { macApi } from "./macctl.ts";
import { clipApi, onClip, startClipboard } from "./clipboard.ts";
import { addNote, pushApi } from "./push.ts";
import { devApi } from "./devtools.ts";
import { startHttps } from "./tls.ts";
import { Access, isEncrypted, isLoopback, isTailscale, setCookie, type Grant } from "./access.ts";
import { harden, page, PAIR_HTML } from "./pages.ts";
import { qr } from "./qr.ts";

const PORT = Number(process.env.HUB_PORT ?? 8787);
const TLS_PORT = Number(process.env.HUB_TLS_PORT ?? 8443); // https per l'iPad (hub/tls.ts); 0 = spento
const DEBUG = !!process.env.HUB_DEBUG;
const WEB_DIST = resolve(import.meta.dir, "../shell/web/dist");

// ------------------------------------------------------------------ accesso

const notifier = new Notifier();
/** Si apre solo quando l'hub parte davvero: i test importano questo file senza toccare ~/.config. */
let access: Access;

/** L'indirizzo https col nome di Tailscale, quando il listener c'è. */
let httpsUrl: string | null = null;
const tailscaleIp = () => lanAddresses().find(isTailscale) ?? null;
/** Dove aprire Cell da un altro dispositivo: prima l'https, che serve al microfono di Safari. */
const addresses = () => {
  const ip = tailscaleIp();
  return { https: httpsUrl, http: ip ? `http://${ip}:${PORT}` : null, local: `http://localhost:${PORT}` };
};

/** Collegare un dispositivo: l'unica chiamata che si fa senza credenziale. L'app Android la tiene da sé (niente cookie). */
async function pair(req: Request, url: URL, ip: string | undefined): Promise<Response> {
  const b = await body(req);
  const { token, device } = access.pair(b.code, b.name, ip);
  console.log(`collegato: ${device.name} (${device.id}) da ${ip ?? "?"}`);
  if (req.headers.get("x-cell-client") === "android") return json({ ok: true, name: device.name, token });
  const res = json({ ok: true, name: device.name });
  res.headers.append("set-cookie", setCookie(token, url.protocol === "https:"));
  return res;
}

/** I dispositivi collegati: elenco, codice per uno nuovo, nome, revoca. */
async function devicesApi(req: Request, p: string, who: string): Promise<Response | null> {
  if (p === "/api/devices" && req.method === "GET") return json({ devices: access.list(who), addresses: addresses(), lan: access.lan, voice: canTranscribe() });
  if (p === "/api/devices/me" && req.method === "GET") return json({ id: who });
  if (req.method !== "POST") return null;
  if (p === "/api/devices/code") {
    const c = access.newCode();
    const a = addresses();
    const site = a.https ?? a.http;
    return json({ ...c, addresses: a, qr: site ? await qr(`${site}/#pair=${c.code}`) : null });
  }
  if (p === "/api/devices/rename") {
    const b = await body(req);
    access.rename(b.id, b.name);
    return json({ ok: true });
  }
  if (p === "/api/devices/revoke") {
    const d = access.revoke((await body(req)).id);
    console.log(`tolto: ${d.name} (${d.id})`);
    return json({ ok: true, name: d.name });
  }
  return null;
}

// ------------------------------------------------------------------ risposte a domande e permessi

export type AnswerIn =
  | { kind: "question"; selections: { indices: number[]; other?: string }[] }
  | { kind: "approval"; allow: boolean }
  | { kind: "terminalChoice"; choiceIndex: number };

/** Oggetto per `ghostex answer-session-chat-prompt --answer-json`. */
export function answerJson(a: AnswerIn): string {
  if (a?.kind === "question") {
    const ok =
      Array.isArray(a.selections) &&
      a.selections.length > 0 &&
      a.selections.every((s) => Array.isArray(s.indices) && s.indices.every((i) => Number.isInteger(i) && i >= 0));
    if (!ok) throw new BadRequest("scegli almeno un'opzione per ogni domanda");
    return JSON.stringify({ kind: "question", selections: a.selections.map((s) => ({ indices: s.indices, other: s.other ?? "" })) });
  }
  if (a?.kind === "approval") return JSON.stringify({ kind: "approval", approvalSend: a.allow ? "1" : "" });
  if (a?.kind === "terminalChoice" && Number.isInteger(a.choiceIndex)) {
    return JSON.stringify({ kind: "terminalChoice", choiceIndex: a.choiceIndex });
  }
  throw new BadRequest("risposta non valida");
}

// ------------------------------------------------------------------ voce (riserva locale con whisper.cpp)

const WHISPER = process.env.WHISPER ?? "whisper-cli";
const WHISPER_MODELS = [process.env.WHISPER_MODEL, join(CONFIG, "whisper.bin")].filter(Boolean) as string[];

const whisperModel = () => WHISPER_MODELS.find((m) => existsSync(m));
const canTranscribe = () => !!whisperModel() && !!Bun.which(WHISPER);

const SILENCE_RMS = 120;

/** Volume dei tratti più forti (RMS a finestre da 100 ms) di un WAV PCM16: se è basso c'è solo silenzio. */
export function wavLoudness(wav: Buffer): number {
  const data = wav.indexOf("data") >= 0 ? wav.indexOf("data") + 8 : 44;
  const samples = Math.floor((wav.length - data) / 2);
  const win = 1600;
  let loudest = 0;
  for (let start = 0; start < samples; start += win) {
    let sum = 0;
    let n = 0;
    for (let i = start; i < Math.min(start + win, samples); i++, n++) {
      const v = wav.readInt16LE(data + i * 2);
      sum += v * v;
    }
    if (n) loudest = Math.max(loudest, Math.sqrt(sum / n));
  }
  return loudest;
}

async function transcribe(wavBase64: string): Promise<string> {
  const model = whisperModel();
  // la pagina riconosce questa frase e mostra come si installa (shell/web/src/VoiceHelp.tsx)
  if (!model || !canTranscribe()) throw new CliError("sul Mac manca la dettatura: servono whisper.cpp e un modello");
  const wav = Buffer.from(wavBase64, "base64");
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF") throw new BadRequest("audio non valido (serve un WAV)");
  // Solo rumore di fondo: Whisper "inventerebbe" parole (es. "Oh!"), meglio dire che non si è sentito niente
  if (wavLoudness(wav) < SILENCE_RMS) return "";
  const file = join(tmpdir(), `cell-voice-${Date.now()}.wav`);
  await Bun.write(file, wav);
  try {
    const out = await run([WHISPER, "-m", model, "-l", process.env.WHISPER_LANG || macLanguage() || "auto", "-nt", "-np", "-f", file], 120_000);
    return out.replace(/\[(BLANK_AUDIO|MUSIC|SILENCE)[^\]]*\]/gi, "").replace(/\s+/g, " ").trim();
  } finally {
    await Bun.file(file).delete().catch(() => {});
  }
}

// ------------------------------------------------------------------ rotte

const json = (data: unknown, status = 200) => Response.json(data, { status });
const ID = /^[\w-]+$/;

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    return (await req.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const need = (v: unknown, what: string): string => {
  const s = String(v ?? "");
  if (!ID.test(s)) throw new BadRequest(`${what} non valido`);
  return s;
};

/** Dopo ogni azione l'inventario si rilegge subito e si spinge ai telefoni. */
const afterAction = () => {
  setTimeout(() => refreshInventory().catch(() => {}), 300);
  return json({ ok: true });
};

/** Come afterAction, con l'id della sessione nata: la Plancia mostra la sua card. */
const created = (r: { session?: { sessionId?: string } }) => {
  afterAction();
  return json({ ok: true, sessionId: r.session?.sessionId ?? null });
};

/** Le azioni sulla sessione: ogni voce è un comando preciso, niente exec generico. */
const SESSION_ACTIONS: Record<string, (id: string, b: Record<string, unknown>) => Promise<unknown>> = {
  rename: (id, b) => {
    const title = String(b.title ?? "").trim();
    if (!title) throw new BadRequest("titolo vuoto");
    return cli(["rename-session", "--session-id", id, flag("title", title), "--json"]);
  },
  sleep: (id) => cli(["sleep", "--session-id", id, "--json"]),
  wake: (id) => cli(["wake", "--session-id", id, "--json"]),
  // Il "Restart" dell'avviso folderAccessLost: dorme, si sveglia e toglie l'avviso. Con sleep e wake l'avviso resta
  // fino al controllo successivo di Ghostex, che passa una volta al minuto
  restart: (id) => cli(["answer-session-chat-prompt", id, "--answer-json", JSON.stringify({ kind: "restartAgent", actionId: "folderAccessRestart" })]),
  kill: (id) => cli(["kill", "--session-id", id, "--json"]),
  pin: (id, b) => cli(["pin-session", id, b.pinned === false ? "false" : "true"]),
  park: (id, b) => cli(["park-session", id, b.parked === false ? "false" : "true", "--json"]),
  seen: (id) => cli(["acknowledge-session-attention", id]),
  message: async (id, b) => sendMessage(id, b, (await inventory()).sessions.find((s) => s.id === id)?.projectId),
  attach: async (_id, b) => saveAttachment(b),
  queue: (id, b) => {
    const run = queueActions[String(b.action)];
    if (!run) throw new BadRequest("azione sulla coda non valida");
    return run(id, b);
  },
  answer: (id, b) => (b.kind === "form" ? answerForm(id, b) : cli(["answer-session-chat-prompt", id, "--answer-json", answerJson(b as AnswerIn)])),
  interrupt: (id) => cli(["interrupt-session-chat", id]),
  // Richiesta di un segreto (ghostex secret request): salva o rifiuta. Il valore va solo a gxserver, mai nei log
  secret: async (id, b) => {
    const requestId = String(b.requestId ?? "");
    if (!/^[0-9a-f]{16,64}$/.test(requestId)) throw new BadRequest("richiesta non valida");
    const s = (await inventory()).sessions.find((x) => x.id === id);
    if (!s) throw new BadRequest("sessione non trovata");
    let answer: { type: "decline" } | { type: "save"; secret: string };
    if (b.decline === true) answer = { type: "decline" };
    else {
      const secret = typeof b.secret === "string" ? b.secret : "";
      if (!secret) throw new BadRequest("scrivi il valore, oppure rifiuta");
      if (secret.length > 10_000) throw new BadRequest("valore troppo lungo");
      answer = { type: "save", secret };
    }
    return gx("answerSecretRequest", { projectId: s.projectId, sessionId: id, requestId, answer }, 30_000);
  },
  // Rewind di Claude Code o Codex fino a prima di un prompt (rifiutato da Ghostex se l'agente lavora)
  rewind: (id, b) => {
    const messageId = String(b.messageId ?? "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(messageId)) throw new BadRequest("messaggio non valido");
    return cliJson(["rewind-session-chat", id, `--message-id=${messageId}`, "--json"], 90_000);
  },
  // Salva un prompt nella libreria di Ghostex (Saved Prompts), legato a sessione e progetto
  stash: async (id, b) => {
    const content = String(b.text ?? "").trim();
    if (!content) throw new BadRequest("testo vuoto");
    const s = (await inventory()).sessions.find((x) => x.id === id);
    return cliJson(["saved-prompts", "save", "--payload-json", JSON.stringify({ content, sessionId: id, projectId: s?.projectId ?? null }), "--json"]);
  },
  // Modello, effort, modalità, fast mode: controllati sul catalogo dell'agente della sessione (hub/models.ts)
  model: async (id, b) => {
    const s = (await inventory()).sessions.find((x) => x.id === id);
    if (!s?.agent) throw new BadRequest("questa sessione non ha un agente");
    const plan = await modelPlan(s.agent, b);
    if (plan.select.length) await cliJson(["select-session-chat-model", id, ...plan.select, "--json"], 30_000);
    // I comandi (es. /effort high) si scrivono nella sessione; se l'agente lavora vanno in coda per il prossimo stop
    for (const c of plan.commands)
      await cli(
        b.defer === true
          ? ["queue-session-chat-prompt", id, c]
          : ["send-session-chat-message", "--session-id", id, "--project-id", s.projectId, `--text=${c}`, "--json"],
        30_000,
      );
    return { ok: true };
  },
};

async function api(req: Request, url: URL, who: string): Promise<Response> {
  const p = url.pathname;
  const devices = p.startsWith("/api/devices") && (await devicesApi(req, p, who));
  if (devices) return devices;
  if (p === "/api/inventory") return json({ ...(await inventory()), error: inventoryError() });
  if (p === "/api/stream") return stream(req, url);
  // Plancia (telefono girato): tasti stile Stream Deck (hub/deck.ts), musica e volume del Mac (hub/media.ts),
  // quote di Claude e stato del Mac (hub/status.ts)
  const plancia =
    (await deckApi(req, url)) ??
    (await mediaApi(req, url)) ??
    (await statusApi(req, url)) ??
    (await macApi(req, url)) ??
    (await clipApi(req, url)) ??
    (await pushApi(req, url)) ??
    (await devApi(req, url));
  if (plancia) return plancia;
  // Progetto e Mac (hub/project.ts): file, modifiche Git, porte e anteprima web
  const proj = p.match(/^\/api\/projects\/([\w-]+)\/(files|search|file|raw|changes)$/);
  // modifica al volo dal telefono girato (hub/edit.ts): solo file di testo che esistono, dentro il progetto
  if (proj && proj[2] === "file" && req.method === "POST") return json(await saveFile(proj[1], await body(req)));
  if (proj && req.method === "GET") {
    const [, pid, what] = proj;
    const q = (k: string) => url.searchParams.get(k) ?? "";
    if (what === "files") return json(await listFiles(pid, q("path")));
    if (what === "search") return json(await searchFiles(pid, q("q")));
    if (what === "file") return json(await readFile(pid, q("path")));
    if (what === "raw") return rawFile(pid, q("path"));
    return json(await gitChanges(pid, q("scope") || "uncommitted"));
  }
  // Agenda (hub/agenda.ts): una chiamata sola manda le modifiche del telefono e riporta quelle nuove
  if (p === "/api/agenda/sync" && req.method === "POST") return json(syncRequest(await body(req)));
  if (p === "/api/agenda/sync" && req.method === "GET") return json(syncRequest({ since: url.searchParams.get("since") ?? 0 }));
  if (p === "/api/diary/sync" && req.method === "POST") return json(diarySync(await body(req)));
  if (p === "/api/diary/work" && req.method === "GET") return json(await dayWork(url.searchParams.get("date")));
  // Trova prompt e Aggiungi progetto (hub/find.ts)
  if (p === "/api/prompts" && req.method === "GET") {
    const q = (k: string) => url.searchParams.get(k) ?? "";
    return json(await searchPrompts({ query: q("q").trim(), project: q("project"), agents: q("agents"), offset: Number(q("offset") || 0), facets: q("facets") === "1", refresh: q("refresh") === "1" }));
  }
  const pr = p.match(/^\/api\/prompts\/([0-9a-f]+)\/(text|favorite|launch)$/);
  if (pr) {
    const [, key, what] = pr;
    if (what === "text" && req.method === "GET") return json(await promptText(key));
    if (what === "favorite" && req.method === "POST") return json(await togglePromptFavorite(key, (await body(req)).favorite));
    if (what === "launch" && req.method === "POST") {
      const b = await body(req);
      const r = await launchPrompt(key, b.action, b.agent, b.title);
      setTimeout(() => refreshInventory().catch(() => {}), 500);
      return json(r);
    }
  }
  // Impostazioni di Ghostex sul Mac (hub/settings.ts)
  if (p === "/api/settings" && req.method === "GET") return json(await listSettings(url.searchParams.get("fresh") === "1"));
  if (p === "/api/settings" && req.method === "POST") {
    const b = await body(req);
    return json({ setting: await setSetting(b.key, b.value) });
  }
  if (p === "/api/settings/reset" && req.method === "POST") return json({ setting: await resetSetting((await body(req)).key) });
  // Git del progetto (hub/git.ts)
  const g = p.match(/^\/api\/git\/([\w-]+)\/(status|log|commit|diff|refs|action)$/);
  if (g) {
    const [, pid, what] = g;
    const q = (k: string) => url.searchParams.get(k) ?? "";
    if (what === "action" && req.method === "POST") {
      const r = await git.action(pid, await body(req));
      setTimeout(() => refreshInventory().catch(() => {}), 300);
      return json(r);
    }
    if (req.method === "GET") {
      if (what === "status") return json(await git.status(pid));
      if (what === "log") return json(await git.log(pid, { skip: Number(q("skip")) || 0, limit: Number(q("limit")) || 60, ref: q("ref") || undefined }));
      if (what === "commit") return json(await git.commit(pid, q("sha")));
      if (what === "diff") return json(await git.fileDiff(pid, q("path"), q("staged") === "1"));
      if (what === "refs") return json(await git.refs(pid));
    }
  }
  // Coordinatori (hub/coordinator.ts)
  if (p === "/api/coordinators/options" && req.method === "GET") return json(await coordinatorOptions());
  if (p === "/api/coordinators" && req.method === "POST") {
    const r = await createCoordinator(await body(req));
    setTimeout(() => refreshInventory().catch(() => {}), 500);
    return json(r);
  }
  if (p === "/api/scheduled/cancel" && req.method === "POST") return json(cancelScheduled((await body(req)).id));
  if (p === "/api/saved-prompts" && req.method === "GET") {
    const r = await cliJson<{ prompts?: { promptId: string; content: string; projectId: string | null; projectName: string | null; updatedAt: string }[] }>([
      "saved-prompts",
      "list",
      "--payload-json",
      "{}",
      "--json",
    ]);
    const pid = url.searchParams.get("projectId");
    const prompts = (r.prompts ?? [])
      .map((x) => ({ promptId: x.promptId, content: x.content, projectId: x.projectId, projectName: x.projectName, updatedAt: x.updatedAt }))
      // prima quelli del progetto della sessione, poi gli altri; i più recenti in alto
      .sort((a, b) => Number(b.projectId === pid) - Number(a.projectId === pid) || b.updatedAt.localeCompare(a.updatedAt));
    return json({ prompts });
  }
  if (p === "/api/saved-prompts/delete" && req.method === "POST") {
    const promptId = String((await body(req)).promptId ?? "");
    if (!/^[\w.:-]{1,80}$/.test(promptId)) throw new BadRequest("prompt non valido");
    return json(await cliJson(["saved-prompts", "delete", "--payload-json", JSON.stringify({ promptId }), "--json"]));
  }
  if (p === "/api/models" && req.method === "GET") {
    const agent = url.searchParams.get("agent") ?? "";
    if (!/^[a-z][\w-]{0,31}$/.test(agent)) throw new BadRequest("agente non valido");
    return json(await modelMenu(agent));
  }
  if (p === "/api/dirs" && req.method === "GET") return json(await browseDirectories(url.searchParams.get("path") ?? ""));
  if (p === "/api/projects" && req.method === "POST") {
    const r = await addProject(await body(req));
    setTimeout(() => refreshInventory().catch(() => {}), 300);
    return json(r);
  }
  if (p === "/api/ports" && req.method === "GET") return json({ ports: await listPorts() });
  if (p === "/api/projects/summary" && req.method === "GET") return json({ projects: await projectsSummary(url.searchParams.has("fresh")) });
  const prev = p.match(/^\/api\/preview\/(\d+)$/);
  if (prev && req.method === "POST") return json(await openPreview(Number(prev[1]), previewAllowed));
  if (p === "/api/attachment" && req.method === "GET") {
    const file = attachmentFile(url.searchParams.get("path") ?? "");
    if (!file || !(await Bun.file(file).exists())) return json({ error: "allegato non trovato" }, 404);
    return new Response(Bun.file(file), { headers: { "cache-control": "private, max-age=86400" } });
  }
  if (p === "/api/transcribe" && req.method === "POST") return json({ text: await transcribe(String((await body(req)).wav ?? "")) });

  if (p === "/api/agents" && req.method === "GET") return json({ agents: await agentTypes() });
  if (p === "/api/agents" && req.method === "POST") {
    const b = await body(req);
    return created(await cliJson(["create-agent", need(b.agentId, "agente"), "--project-id", need(b.projectId, "progetto"), "--json"], 60_000));
  }
  if (p === "/api/terminals" && req.method === "POST") {
    const b = await body(req);
    return created(await cliJson(["create-session", "--project-id", need(b.projectId, "progetto"), "--start", "--json"], 60_000));
  }
  if (p === "/api/previous" && req.method === "GET") {
    const q = url.searchParams.get("query")?.trim();
    return json(await cliJson(["previous-sessions", "--limit", "40", "--json", ...(q ? [flag("query", q)] : [])]));
  }
  if (p === "/api/previous/restore" && req.method === "POST") {
    const b = await body(req);
    await cli(["restore-previous-session", "--project-id", need(b.projectId, "progetto"), "--session-id", need(b.sessionId, "sessione"), "--json"]);
    return afterAction();
  }

  const m = p.match(/^\/api\/sessions\/([\w-]+)\/([a-z]+)$/);
  if (!m) return json({ error: "not found" }, 404);
  const [, id, action] = m;
  if (action === "chat" && req.method === "GET") {
    const before = url.searchParams.get("before");
    return json(
      await readChat(id, {
        fingerprint: url.searchParams.get("fingerprint") ?? undefined,
        before: before ? Number(before) : undefined,
        subagent: url.searchParams.get("subagent") ?? undefined,
        parentAgentSessionId: agentRef(id)?.agentSessionId,
        // l'anteprima del telefono girato chiede solo gli ultimi passi
        limit: url.searchParams.has("limit") ? Math.min(60, Math.max(1, Number(url.searchParams.get("limit")) || 60)) : undefined,
      }),
    );
  }
  // I subagenti lanciati da Claude in questa sessione (hub/subagents.ts): la conversazione di ognuno si legge con chat?subagent=<id>
  if (action === "subagents" && req.method === "GET") {
    const ref = agentRef(id);
    const s = (await inventory()).sessions.find((x) => x.id === id);
    const busy = !!s && ["working", "background", "approval", "question"].includes(s.indicator ?? "");
    return json({ items: ref ? listSubagents(ref.agentSessionId, ref.projectPath, busy).slice(0, 60) : [] });
  }
  // Invio programmato (hub/scheduled.ts), export e passaggio a un altro agente (hub/export.ts)
  if (action === "coordinator" && req.method === "GET") return json(await coordinatorStatus(id));
  if (action === "threads" && req.method === "POST") {
    const r = await threadAction(id, await body(req));
    setTimeout(() => refreshInventory().catch(() => {}), 300);
    return json(r ?? { ok: true });
  }
  if (action === "scheduled" && req.method === "GET") return json({ items: listScheduled(id) });
  if (action === "schedule" && req.method === "POST") return json(await schedule(id, await body(req)));
  if (action === "turns" && req.method === "GET") {
    const f = (k: string) => url.searchParams.get(k) === "1";
    return json(await countTurns(id, { commands: f("commands"), patches: f("patches"), reasoning: f("reasoning") }));
  }
  if (action === "export" && req.method === "POST") return json(await exportTranscript(id, await body(req)));
  if (action === "handoff" && req.method === "POST") {
    const r = await handoff(id, await body(req));
    setTimeout(() => refreshInventory().catch(() => {}), 500);
    return json(r);
  }
  if (action === "catchup" || action === "note") {
    const s = (await inventory()).sessions.find((x) => x.id === id);
    if (!s) return json({ error: "sessione non trovata" }, 404);
    if (action === "catchup" && req.method === "GET") return json(await catchUp(s.projectId, id, url.searchParams.get("refresh") === "1"));
    if (action === "note" && req.method === "GET") return json(await readNote(s.projectId, id));
    if (action === "note" && req.method === "POST") return json(await saveNote(s.projectId, id, (await body(req)).note));
  }
  if (action === "search" && req.method === "GET") return json(await searchChat(id, url.searchParams.get("q") ?? ""));
  if (action === "suggest" && req.method === "GET") return json(await suggest(id, url.searchParams.get("kind"), url.searchParams.get("q") ?? ""));
  const run = SESSION_ACTIONS[action];
  if (!run || req.method !== "POST") return json({ error: "not found" }, 404);
  const result = await run(id, await body(req));
  if (action === "attach" || action === "stash") return json(result);
  return afterAction();
}

/**
 * Stream di eventi (SSE).
 *  - interfaccia web: l'inventario a ogni cambiamento;
 *  - servizio nativo (?notify=1): notify/clear per le notifiche, più i soli conteggi (inventario leggero).
 * Un battito ogni 25 s tiene viva la connessione.
 */
function stream(req: Request, url: URL): Response {
  const enc = new TextEncoder();
  const native = url.searchParams.get("notify") === "1";
  const offs: (() => void)[] = [];
  let beat: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    for (const off of offs) off();
    offs.length = 0;
    clearInterval(beat);
  };
  const body = new ReadableStream({
    start(ctrl) {
      const send = (event: string, data: unknown) => {
        try {
          ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          stop(); // il telefono se n'è andato
        }
      };
      const push = (inv: Inventory) => (native ? send("counts", inv.counts) : send("inventory", inv));
      inventory().then(
        async (inv) => {
          push(inv);
          if (native) for (const n of await notifier.snapshot(inv)) send("notify", n);
        },
        (e) => send("hub-error", { error: (e as Error).message }),
      );
      offs.push(onInventory(push));
      if (native) offs.push(notifier.on((e) => send(e.type, e.data)));
      // appunti dal Mac: il testo va solo al servizio del telefono (Watcher.java); la Plancia legge lo stato a parte
      if (native) offs.push(onClip((c) => send("clipboard", { seq: c.seq, text: c.text })));
      beat = setInterval(() => send("beat", {}), 25_000);
      req.signal.addEventListener("abort", stop);
    },
    cancel: stop,
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
}

/** L'interfaccia compilata, con index.html per ogni percorso sconosciuto. */
async function web(req: Request, url: URL): Promise<Response> {
  const path = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
  const file = Bun.file(join(WEB_DIST, path === "/" ? "index.html" : path));
  if (path !== "/" && path !== "/index.html" && (await file.exists())) return new Response(file);
  const index = Bun.file(join(WEB_DIST, "index.html"));
  if (await index.exists()) return page(await index.text(), req);
  return new Response("Interfaccia non compilata: cell install", { status: 503 });
}

/** Per le anteprime dei siti (hub/project.ts): stessi dispositivi, ma niente webhook né token nell'indirizzo. */
const previewAllowed = (req: Request, url: URL, ip: string | undefined) => access.check(req, url, ip, true).ok;

// Diagnostica dei dispositivi nuovi (iPad): le richieste rifiutate e gli errori della pagina finiscono nel log
// dell'hub (~/Library/Logs/cell-hub.log), senza mai il token. Con un tetto, così nessuno può riempire il log.
const logBudget = { at: 0, n: 0 };
function logOk(): boolean {
  const now = Date.now();
  if (now - logBudget.at > 60_000) Object.assign(logBudget, { at: now, n: 0 });
  return ++logBudget.n <= 30;
}
function logRefused(req: Request, url: URL, ip: string | undefined, g: Extract<Grant, { ok: false }>) {
  if (logOk()) console.log(`${g.status} ${req.method} ${url.pathname} da ${ip ?? "?"} (${g.why}) ${req.headers.get("user-agent")?.slice(0, 160) ?? ""}`);
}
async function clientLog(req: Request, ip: string | undefined): Promise<Response> {
  const text = (await req.text()).slice(0, 2000).replace(/token=[\w-]+/g, "token=…");
  if (logOk()) console.log(`pagina ${ip ?? "?"}: ${text}`);
  return new Response(null, { status: 204 });
}

const wantsPage = (req: Request, url: URL) => req.method === "GET" && !url.pathname.startsWith("/api/") && !!req.headers.get("accept")?.includes("text/html");

async function handle(req: Request, ip: string | undefined): Promise<Response> {
  const url = new URL(req.url);
  // senza credenziale: l'icona che i browser chiedono da soli, "ci sei?" e il collegamento di un dispositivo
  if (url.pathname === "/favicon.ico") return new Response(null, { status: 404 });
  const g = access.check(req, url, ip);
  if (!g.ok) {
    const closed = access.gate(req, url, ip);
    if (!closed && url.pathname === "/api/health") return json({ ok: true, product: "cell-hub" });
    if (!closed && url.pathname === "/api/pair" && req.method === "POST") return pair(req, url, ip);
    const asked = wantsPage(req, url);
    // la prima visita di un dispositivo nuovo non è un'anomalia: nel log solo il resto
    if (!asked || g.why !== "senza credenziale") logRefused(req, url, ip, g);
    if (asked && !closed) return page(PAIR_HTML, req, 401);
    return json({ error: g.error }, g.status);
  }
  if (url.pathname === "/api/health") return json({ ok: true, product: "cell-hub" });
  if (url.pathname === "/api/pair" && req.method === "POST") return pair(req, url, ip); // ricollegarsi quando si è già dentro
  if (url.pathname === "/api/client-log" && req.method === "POST") return clientLog(req, ip);
  // Le risposte alle richieste di segreti portano password e chiavi: solo su connessioni cifrate
  if (req.method === "POST" && /^\/api\/sessions\/[\w-]+\/secret$/.test(url.pathname) && !isEncrypted(ip))
    return json({ error: "Per sicurezza password e chiavi si mandano solo via Tailscale o col cavo, non sulla Wi-Fi in chiaro." }, 403);
  const res = url.pathname.startsWith("/api/") ? access.watch(await api(req, url, g.who), g.who) : await web(req, url);
  if (g.device && wantsPage(req, url)) keepCookie(req, url, res);
  return res;
}

/** A ogni apertura il cookie riparte da capo, così chi usa Cell non deve ricollegarsi. */
function keepCookie(req: Request, url: URL, res: Response) {
  const https = url.protocol === "https:";
  const now = req.headers.get("cookie")?.match(https ? /(?:^|;\s*)__Host-cell=([\w-]+)/ : /(?:^|;\s*)cell=([\w-]+)/)?.[1];
  if (now) res.headers.append("set-cookie", setCookie(now, https));
}

const lanAddresses = () =>
  Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i!.address);

if (import.meta.main) {
  access = new Access({
    dir: CONFIG,
    lan: process.env.HUB_LAN === "1",
    // gli altri dispositivi lo vengono a sapere: un collegamento che non hai fatto tu si vede
    onPair: (d) => addNote({ title: "Nuovo dispositivo collegato", text: `${d.name}${d.ip ? `, ${d.ip}` : ""}. Se non sei stato tu, toglilo da Impostazioni → Dispositivi.`, level: "warn" }),
  });
  // Il Mac non deve dormire mentre è attaccato alla corrente, se no dal telefono (fuori casa) l'hub non risponde.
  // caffeinate -s vale solo sotto alimentatore (a batteria il Mac dorme come sempre; lo schermo si spegne comunque)
  // e -w lo lega a questo processo: se l'hub si ferma, si ferma anche lui.
  Bun.spawn(["/usr/bin/caffeinate", "-s", "-w", String(process.pid)], { stdout: "ignore", stderr: "ignore" });
  startInventoryPolling();
  agentTypes().catch(() => {}); // già pronti quando apri "Nuovo": la shell di login ci mette un secondo
  startScheduler();
  startClipboard(); // solo se gli appunti condivisi sono accesi (~/.config/cell-agent/clip.json)
  onInventory((inv) => notifier.update(inv).catch((e) => console.error("notifiche:", (e as Error).message)));
  // La stessa configurazione per http (:8787, il telefono) e https (:8443, l'iPad: hub/tls.ts)
  // In ascolto su tutte le interfacce perché quella di Tailscale va e viene: chi arriva da altrove lo ferma access.ts
  const isVoice = (d: TermData | VoiceData): d is VoiceData => "kind" in d && d.kind === "voice";
  const listen = (port: number, tls?: { cert: string; key: string }) => Bun.serve<TermData | VoiceData>({
    hostname: "0.0.0.0",
    port,
    tls,
    idleTimeout: 0, // lo stream SSE resta aperto
    maxRequestBodySize: 48 * 1024 * 1024, // un allegato da 25 MB in base64, con un po' di margine
    // due tipi di WebSocket: il terminale (hub/terminal.ts) e la conversazione a voce (hub/voice.ts)
    websocket: {
      open(ws) {
        ws.data.untrack = access.track(ws.data.who, () => ws.close(4001, "dispositivo tolto"));
        if (isVoice(ws.data)) voiceSocket.open(ws as ServerWebSocket<VoiceData>);
        else terminalSocket.open(ws as ServerWebSocket<TermData>);
      },
      message(ws, msg) {
        if (isVoice(ws.data)) voiceSocket.message(ws as ServerWebSocket<VoiceData>, msg);
        else terminalSocket.message(ws as ServerWebSocket<TermData>, msg);
      },
      close(ws) {
        ws.data.untrack?.();
        if (isVoice(ws.data)) voiceSocket.close(ws as ServerWebSocket<VoiceData>);
        else terminalSocket.close(ws as ServerWebSocket<TermData>);
      },
      idleTimeout: 0,
      maxPayloadLength: 4 * 1024 * 1024,
    },
    async fetch(req, srv) {
      const t0 = Date.now();
      try {
        // Terminale: WebSocket verso un PTY con `ghostex attach` (hub/terminal.ts)
        const url = new URL(req.url);
        const term = url.pathname.match(/^\/api\/sessions\/([\w-]+)\/terminal$/);
        // Parla: il microfono dell'iPad in arrivo, la voce del Mac in uscita (hub/voice.ts)
        if (url.pathname === "/api/voice" && req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const ip = srv.requestIP(req)?.address;
          const g = access.check(req, url, ip);
          if (!g.ok) {
            logRefused(req, url, ip, g);
            return json({ error: g.error }, g.status);
          }
          if (srv.upgrade(req, { data: { kind: "voice", who: g.who } satisfies VoiceData })) return undefined as unknown as Response;
          return json({ error: "upgrade non riuscito" }, 400);
        }
        if (term && req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const ip = srv.requestIP(req)?.address;
          const g = access.check(req, url, ip);
          if (!g.ok) {
            logRefused(req, url, ip, g);
            return json({ error: g.error }, g.status);
          }
          const s = (await inventory()).sessions.find((x) => x.id === term[1]);
          if (!s) return json({ error: "sessione non trovata" }, 404);
          const data: TermData = { sessionId: s.id, projectId: s.projectId, who: g.who, ...initialSize(url) };
          if (srv.upgrade(req, { data })) return undefined as unknown as Response;
          return json({ error: "upgrade non riuscito" }, 400);
        }
        const res = harden(await handle(req, srv.requestIP(req)?.address));
        if (DEBUG) console.log(`${req.method} ${url.pathname} ${res.status} ${Date.now() - t0}ms`);
        return res;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`${req.method} ${new URL(req.url).pathname} → ${msg}`);
        const status = e instanceof BadRequest ? 400 : e instanceof Conflict ? 409 : e instanceof Unsupported ? 501 : e instanceof CliError ? 502 : 500;
        return harden(json({ error: msg }, status));
      }
    },
  });
  const server = listen(PORT);
  console.log(`cell hub su :${server.port}`);
  for (const ip of lanAddresses()) if (access.lan || isTailscale(ip)) console.log(`  in rete:   http://${ip}:${PORT}/`);
  if (access.lan) console.warn("  HUB_LAN=1: aperto anche alla rete locale, dove l'http viaggia in chiaro. Solo su reti di cui ti fidi.");
  console.log("  collega un dispositivo: cell pair");
  // la riga https arriva quando il listener è su; anche le anteprime dei server (project.ts) usano quel certificato
  if (TLS_PORT)
    startHttps({
      port: TLS_PORT,
      listen: (tls, domain) => {
        httpsUrl = `https://${domain}:${TLS_PORT}`;
        setPreviewTls(tls);
        void reopenPreviews();
        return listen(TLS_PORT, tls);
      },
    });
  // i siti aperti prima di un riavvio tornano sulle stesse porte
  void keepPreviews({ file: join(CONFIG, "preview-ports.json"), port: PORT, tlsPort: TLS_PORT, authorized: previewAllowed });
}
