// bun test hub
import { expect, test } from "bun:test";
import { buildInventory, displayStatus, sortForSidebar, toSession, type RawSession } from "./inventory.ts";
import { answerJson } from "./server.ts";
import { summarize, toDoc, toItems } from "./chat.ts";

// Forme prese da `ghostex sessions --json --mobile-summary` di Ghostex 10.45 (21/11/2026)
const base: RawSession = {
  sessionId: "G1",
  projectId: "P1",
  displayTitle: "∗ Titolo",
  agent: "claude",
  kind: "agent",
  activity: "idle",
  status: "running",
  isLive: true,
  isSleeping: false,
  lastInteractionAt: "2026-11-21T10:00:00Z",
  createdAt: "2026-11-01T10:00:00Z",
  provider: "zmx",
};

test("domanda in attesa (programStatus blocked/question)", () => {
  const s = toSession({
    ...base,
    activity: "attention",
    programStatus: { governs: true, state: "blocked", kind: "question", message: "answer: Quale colore? (Rosso · Verde · Blu)" },
  });
  expect(s).toMatchObject({ indicator: "question", needsYou: true, done: false, title: "Titolo", note: "ti chiede: Quale colore? (Rosso · Verde · Blu)" });
});

test("pausa per salvaguardie (blocked, dialog open, activity idle): ti aspetta", () => {
  const s = toSession({ ...base, programStatus: { governs: true, state: "blocked", message: "dialog open" } });
  expect(s).toMatchObject({ indicator: "attention", needsYou: true, note: "in attesa sul Mac" });
});

test("turno finito: done, non needsYou", () => {
  const s = toSession({ ...base, activity: "attention", programStatus: { governs: true, state: "done" }, attention: { enteredAt: "2026-11-20T15:34:10Z" } });
  expect(s).toMatchObject({ indicator: "attention", needsYou: false, done: true, note: "ha finito", attentionAt: "2026-11-20T15:34:10Z" });
});

test("al lavoro, con messaggio del programma", () => {
  const s = toSession({ ...base, activity: "working", programStatus: { governs: true, state: "working", message: "Start dev server" }, workingStartedAt: "2026-11-21T09:00:00Z" });
  expect(s).toMatchObject({ indicator: "working", note: "Start dev server", workingSince: "2026-11-21T09:00:00Z", display: "working" });
});

test("campi delle versioni nuove: permesso, domanda con capability, errore", () => {
  expect(toSession({ ...base, awaitingApproval: true }).indicator).toBe("approval");
  expect(toSession({ ...base, awaitingAnswer: true }, { awaitingAnswer: true }).indicator).toBe("question");
  expect(toSession({ ...base, awaitingAnswer: true }, {}).indicator).toBe(null);
  expect(toSession({ ...base, blockedSince: "2026-11-21" }).indicator).toBe("failed");
  expect(toSession({ ...base, activity: "attention", attention: { kind: "finished" } })).toMatchObject({ done: true, needsYou: false });
  expect(toSession({ ...base, activity: "attention", attention: { kind: "needsInput" } })).toMatchObject({ done: false, needsYou: true });
});

test("displayStatus come l'app ufficiale", () => {
  expect(displayStatus({ activity: "", status: "", isSleeping: true, isLive: false })).toBe("sleep");
  expect(displayStatus({ activity: "busy", status: "running", isSleeping: false, isLive: true })).toBe("working");
  expect(displayStatus({ activity: "idle", status: "running", isSleeping: false, isLive: true })).toBe("idle");
  expect(displayStatus({ activity: "", status: "running", isSleeping: false, isLive: true })).toBe("idle");
});

test("ordine: fissate, nuove, attenzione > lavoro > altro, recenti; parcheggiate in fondo", () => {
  const now = Date.parse("2026-11-21T12:00:00Z");
  const mk = (id: string, extra: Partial<RawSession>) => toSession({ ...base, sessionId: id, ...extra });
  const out = sortForSidebar(
    [
      mk("vecchia", { lastInteractionAt: "2026-11-21T08:00:00Z" }),
      mk("parcheggiata", { isParked: true, activity: "attention" }),
      mk("lavora", { activity: "working" }),
      mk("fissata", { isPinned: true }),
      mk("nuova", { createdAt: "2026-11-21T11:55:00Z" }),
      mk("attenzione", { activity: "attention" }),
      mk("recente", { lastInteractionAt: "2026-11-21T11:00:00Z" }),
    ],
    now,
  );
  expect(out.map((s) => s.id)).toEqual(["fissata", "nuova", "attenzione", "lavora", "recente", "vecchia", "parcheggiata"]);
});

test("buildInventory: niente side chat, conteggi", () => {
  const inv = buildInventory({
    sessions: [
      { ...base, sessionId: "a", activity: "working" },
      { ...base, sessionId: "b", programStatus: { governs: true, state: "blocked", kind: "question" } },
      { ...base, sessionId: "c", sideChatParentSessionId: "a" },
    ],
    projects: [{ projectId: "P1", name: "cell-agent", path: "/x" }],
    agents: [{ agentId: "claude", name: "Claude" }],
  });
  expect(inv.sessions.map((s) => s.id).sort()).toEqual(["a", "b"]);
  expect(inv.counts).toEqual({ needsYou: 1, working: 1, done: 0 });
  expect(inv.agents).toEqual([{ id: "claude", name: "Claude" }]);
});

test("answerJson: i formati che vuole Ghostex", () => {
  expect(JSON.parse(answerJson({ kind: "question", selections: [{ indices: [2] }] }))).toEqual({
    kind: "question",
    selections: [{ indices: [2], other: "" }],
  });
  expect(JSON.parse(answerJson({ kind: "approval", allow: true }))).toEqual({ kind: "approval", approvalSend: "1" });
  expect(JSON.parse(answerJson({ kind: "approval", allow: false }))).toEqual({ kind: "approval", approvalSend: "" });
  expect(JSON.parse(answerJson({ kind: "terminalChoice", choiceIndex: 1 }))).toEqual({ kind: "terminalChoice", choiceIndex: 1 });
  // la risposta vuota (che gxserver accetterebbe senza effetto) va rifiutata qui
  expect(() => answerJson({ kind: "question", selections: [] })).toThrow();
  expect(() => answerJson({ kind: "nope" } as never)).toThrow();
});

test("toItems: testo, firma di un altro agente, strumento con risultato e diff, righe tecniche saltate", () => {
  const items = toItems([
    { id: "u0", role: "user", blocks: [{ type: "text", text: "<local-command-stdout>Cancelled</local-command-stdout>" }] },
    {
      id: "u1",
      role: "user",
      timestamp: 1795276374090,
      blocks: [{ type: "text", text: "Ciao\n\nMessage from another agent\nAgent: Claude\nSession: Un altro agente\nSession ID: G1abc" }],
    },
    { id: "r1", role: "reasoning", blocks: [{ type: "text", text: "penso…" }] },
    {
      id: "a1",
      role: "assistant",
      blocks: [
        { type: "text", text: "Modifico il file." },
        { type: "tool-call", name: "Edit", callId: "c1", input: { file_path: "/x/ui.tsx", old_string: "a", new_string: "b" } },
        { type: "tool-call", name: "Bash", callId: "c2", input: { command: "bun test\nsecondo", description: "Esegue i test" } },
      ],
    },
    {
      id: "t1",
      role: "tool",
      blocks: [
        { type: "tool-result", callId: "c1", output: "ok", patch: { hunks: [{ oldStart: 14, newStart: 14, heading: "fn", lines: [" a", "-b", "+c"] }] } },
        { type: "tool-result", callId: "c2", output: "boom", isError: true },
      ],
    },
  ]);
  expect(items.map((i) => i.kind)).toEqual(["user", "reasoning", "assistant", "tool", "tool"]);
  expect(items[0]).toMatchObject({ text: "Ciao", fromAgent: "Un altro agente", at: 1795276374090 });
  expect(items[3]).toMatchObject({ name: "Edit", summary: "/x/ui.tsx", done: true, isError: false, patch: { created: false, hunks: [{ oldStart: 14, lines: [" a", "-b", "+c"] }] } });
  expect(items[4]).toMatchObject({ name: "Bash", summary: "bun test", done: true, isError: true, output: "boom" });
});

test("toDoc: domanda multipla in attesa (forma vista dal vivo), coda senza firma, opzioni", () => {
  const doc = toDoc({
    fingerprint: "9b01",
    working: false,
    hasMore: true,
    beforeOffset: 123,
    lifecycle: { state: "working", timestamp: 1795276374090 },
    prompt: {
      kind: "question",
      toolUseId: "toolu_x",
      questions: [
        { question: "Frutto?", header: "Frutto", multiSelect: false, options: [{ label: "Mela", description: "Mela" }] },
        { question: "Stagioni?", header: "Stagioni", multiSelect: true, options: [{ label: "Primavera" }, { label: "Estate" }] },
      ],
    },
    queue: [{ id: "Q1", text: "Dimmi una cosa\n\nMessage from another agent\nSession: X", state: "queued" }],
    sessionAgentId: "claude",
    selectedOptions: {
      model: { value: "opus[1m]", label: "Opus 5.5" },
      effort: { value: "xhigh", label: "xhigh" },
      mode: { value: "manual", label: "Manual" },
      fast: false,
      contextUsage: { usedPercentage: 27, usedTokens: 271274, windowSize: 1000000 },
      claudeStatus: { cost: { totalUsd: 191.4, durationMs: 1000, linesAdded: 10, linesRemoved: 2 }, rateLimits: { sevenDay: { usedPercentage: 26, resetsAt: 1795615200 } } },
    },
    agentFleet: { agents: [{ id: "a4b", name: "web-fetch", status: "working", model: "claude-haiku-5-5", effort: "medium", task: "Leggi", elapsedSeconds: 60 }], stale: false },
    unavailableModes: [{ value: "bypass", why: "serve il flag" }],
    messages: [],
  });
  expect(doc.pending).toEqual({
    kind: "question",
    questions: [
      { question: "Frutto?", header: "Frutto", multiSelect: false, options: [{ label: "Mela", description: "Mela" }] },
      { question: "Stagioni?", header: "Stagioni", multiSelect: true, options: [{ label: "Primavera", description: "" }, { label: "Estate", description: "" }] },
    ],
  });
  expect(doc.queue).toEqual([{ id: "Q1", text: "Dimmi una cosa", state: "queued" }]);
  expect(doc.options).toEqual({ model: "Opus 5.5", effort: "xhigh", mode: "Manual", modelValue: "opus[1m]", effortValue: "xhigh", modeValue: "manual", fast: false });
  expect(doc.agent).toBe("claude");
  expect(doc.context).toEqual({ percent: 27, used: 271274, window: 1000000 });
  expect(doc.stats).toMatchObject({ costUsd: 191.4, linesAdded: 10, limits: [{ name: "sevenDay", percent: 26, resetsAt: 1795615200 }], cache: null });
  expect(doc.fleet).toEqual([{ id: "a4b", name: "web-fetch", status: "working", model: "claude-haiku-5-5", effort: "medium", task: "Leggi", elapsedSeconds: 60 }]);
  expect(doc.unavailableModes).toEqual([{ value: "bypass", why: "serve il flag" }]);
  expect(doc).toMatchObject({ fingerprint: "9b01", hasMore: true, beforeOffset: 123, workingSince: 1795276374090 });
});

test("summarize: comando, file, url", () => {
  expect(summarize("Bash", { command: "ls -la\nsecondo", description: "Lista" })).toBe("ls -la");
  expect(summarize("Read", { file_path: "/a/b.ts" })).toBe("/a/b.ts");
  expect(summarize("WebFetch", { url: "https://x.dev", prompt: "…" })).toBe("https://x.dev");
});

// ------------------------------------------------------------------ notifiche
import { buildNotification, Notifier, type NotifyEvent } from "./notify.ts";
import type { ChatDoc } from "./chat.ts";

const emptyDoc = (over: Partial<ChatDoc> = {}): ChatDoc => ({
  fingerprint: "",
  working: false,
  status: "",
  hasMore: false,
  beforeOffset: null,
  workingSince: null,
  pending: null,
  notice: null,
  queue: [],
  agent: "claude",
  options: { model: "", effort: "", mode: "", modelValue: "", effortValue: "", modeValue: "", fast: false },
  context: null,
  stats: null,
  fleet: [],
  unavailableModes: [],
  secretRequests: [],
  apiRetry: null,
  items: [],
  ...over,
});

test("notifica di permesso: pulsanti con le righe di Claude (terminalChoice)", () => {
  const s = toSession({ ...base, sessionId: "G9", activity: "attention", programStatus: { governs: true, state: "blocked", kind: "permission", message: "Bash" } });
  const n = buildNotification(
    s,
    emptyDoc({
      pending: { kind: "approval", tool: "Bash", detail: "echo x" },
      notice: {
        kind: "permissionPrompt",
        title: "Allow this?",
        detail: "",
        choices: [
          { index: 0, label: "Yes" },
          { index: 1, label: "Yes, and always allow" },
          { index: 3, label: "No" },
        ],
        permission: { source: "Bash command", subject: "Scrive un file", content: "echo x > /tmp/y", question: "Proceed?" },
      },
    }),
    false,
  )!;
  expect(n.kind).toBe("approval");
  expect(n.body).toBe("Scrive un file\necho x > /tmp/y");
  expect(n.actions).toEqual([
    { label: "Consenti", path: "/api/sessions/G9/answer", body: { kind: "terminalChoice", choiceIndex: 0 } },
    { label: "Nega", path: "/api/sessions/G9/answer", body: { kind: "terminalChoice", choiceIndex: 3 } },
  ]);
});

test("notifica di domanda: un pulsante per opzione solo se è semplice", () => {
  const s = toSession({ ...base, sessionId: "G8", programStatus: { governs: true, state: "blocked", kind: "question", message: "x" } });
  const one = buildNotification(
    s,
    emptyDoc({ pending: { kind: "question", questions: [{ question: "Mare o montagna?", header: "", multiSelect: false, options: [{ label: "Mare", description: "" }, { label: "Montagna", description: "" }] }] } }),
    false,
  )!;
  expect(one.actions.map((a) => [a.label, a.body])).toEqual([
    ["Mare", { kind: "question", selections: [{ indices: [0] }] }],
    ["Montagna", { kind: "question", selections: [{ indices: [1] }] }],
  ]);
  const multi = buildNotification(
    s,
    emptyDoc({ pending: { kind: "question", questions: [{ question: "Stagioni?", header: "", multiSelect: true, options: [{ label: "A", description: "" }] }] } }),
    false,
  )!;
  expect(multi.actions).toEqual([]);
});

test("notifica di fine: ultima risposta e risposta dalla notifica", () => {
  const s = toSession({ ...base, sessionId: "G7", activity: "attention", programStatus: { governs: true, state: "done" } });
  const n = buildNotification(s, emptyDoc({ items: [{ kind: "assistant", id: "a", at: null, text: "Ho finito\n\ntutto." }] }), false)!;
  expect(n).toMatchObject({ kind: "done", title: "Titolo ha finito", body: "Ho finito tutto.", reply: { path: "/api/sessions/G7/message" } });
});

test("Notifier: niente al primo giro, notify all'ingresso in attesa, clear all'uscita", async () => {
  const events: NotifyEvent[] = [];
  const nf = new Notifier(async () => emptyDoc());
  nf.on((e) => events.push(e));
  const inv = (sessions: RawSession[]) => buildInventory({ sessions });
  const idle = { ...base, sessionId: "G1" };
  const asks = { ...base, sessionId: "G1", programStatus: { governs: true, state: "blocked", kind: "question", message: "Q?" } };
  await nf.update(inv([asks])); // primo giro: solo memoria
  expect(events).toEqual([]);
  await nf.update(inv([idle]));
  expect(events.map((e) => e.type)).toEqual(["clear"]);
  await nf.update(inv([asks]));
  expect(events.map((e) => e.type)).toEqual(["clear", "notify"]);
  await nf.update(inv([asks])); // nessun cambiamento: nessun evento
  expect(events).toHaveLength(2);
  await nf.update(inv([])); // sessione chiusa
  expect(events.map((e) => e.type)).toEqual(["clear", "notify", "clear"]);
});

// ------------------------------------------------------------------ allegati
import { attachmentKind, attachmentName, withAttachments } from "./chat.ts";

test("allegati: tipo, nome come l'app ufficiale, riferimenti nel testo", () => {
  expect(attachmentKind("image/jpeg", "a.jpg")).toBe("Image");
  expect(attachmentKind("application/octet-stream", "Doc.PDF")).toBe("PDF");
  expect(attachmentKind("text/plain", "note.txt")).toBe("File");
  expect(attachmentName("Image", "IMG_001.JPG", 1795280000000)).toBe("1795280000000.jpg");
  expect(attachmentName("File", "Il mio file (v2).txt", 1795280000000)).toBe("1795280000000-Ilmiofilev2.txt");
  expect(attachmentName("File", "???", 1)).toBe("1-attachment.bin");
  expect(
    withAttachments("Guarda qui", [
      { path: "/h/i/1.png", kind: "Image" },
      { path: "/h/f/2-doc.pdf", kind: "PDF" },
    ]),
  ).toBe("Guarda qui\n[Image #1](/h/i/1.png)\n[PDF #2](/h/f/2-doc.pdf)");
});

// ------------------------------------------------------------------ dettatura
import { wavLoudness } from "./server.ts";

test("wavLoudness: silenzio basso, voce alta", () => {
  const wav = (fill: (i: number) => number) => {
    const n = 16000;
    const b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0);
    b.write("data", 36);
    for (let i = 0; i < n; i++) b.writeInt16LE(fill(i), 44 + i * 2);
    return b;
  };
  expect(wavLoudness(wav(() => 0))).toBe(0);
  expect(wavLoudness(wav((i) => (i % 2 ? 30 : -30)))).toBeLessThan(120);
  expect(wavLoudness(wav((i) => Math.round(4000 * Math.sin(i / 5))))).toBeGreaterThan(1000);
});

// ------------------------------------------------------------------ modello ed effort
import { catalog, modelMenu, modelPlan } from "./models.ts";

test("catalogo estratto da gxserver: Claude ha Opus 5.5 e gli effort (senza ultracode)", async () => {
  const cat = await catalog();
  expect(cat?.schemaVersion).toBe(1);
  const menu = await modelMenu("claude");
  expect(menu.models.map((m) => m.value)).toContain("opus[1m]");
  const opus = menu.models.find((m) => m.value === "opus[1m]")!;
  expect(opus.efforts).toContain("xhigh");
  expect(opus.efforts).not.toContain("ultracode");
  expect(menu.effortIsDefault).toBe(true);
  expect(menu.modes.map((m) => m.value)).toEqual(["manual", "accept-edits", "auto", "plan", "bypass"]);
});

test("cambio di modello: argomenti e comandi controllati", async () => {
  // Claude: modello e modalità via Ghostex (solo questa sessione), effort con /effort
  expect(await modelPlan("claude", { model: "sonnet", effort: "high" })).toEqual({ select: ["--model=sonnet", "--scope", "session"], commands: ["/effort high"] });
  expect(await modelPlan("claude", { effort: "max" })).toEqual({ select: [], commands: ["/effort max"] });
  expect(await modelPlan("claude", { mode: "plan", defer: true })).toEqual({ select: ["--mode=plan", "--defer"], commands: [] });
  expect(await modelPlan("claude", { fast: true })).toEqual({ select: ["--fast-mode", "on"], commands: [] });
  // Codex: l'effort va con il modello attuale, la modalità è --permissions
  expect(await modelPlan("codex", { effort: "high", currentModel: "gpt-6-sol" })).toEqual({ select: ["--model=gpt-6-sol", "--effort=high", "--scope", "session"], commands: [] });
  expect(await modelPlan("codex", { mode: "read-only" })).toEqual({ select: ["--permissions=read-only"], commands: [] });
  await expect(modelPlan("codex", { effort: "high" })).rejects.toThrow("serve anche il modello");
  await expect(modelPlan("claude", { model: "--evil" })).rejects.toThrow("modello non valido");
  await expect(modelPlan("claude", { model: "haiku", effort: "ultracode" })).rejects.toThrow("effort non valido");
  await expect(modelPlan("claude", { effort: "ultracode" })).rejects.toThrow("effort non valido");
  await expect(modelPlan("claude", { mode: "yolo" })).rejects.toThrow("modalità non valida");
});

import { splitAgentFooter } from "./chat.ts";

test("messaggio da un altro agente: blocco in coda o in testa", () => {
  expect(splitAgentFooter("Ciao\n\nMessage from another agent\nAgent: Claude\nSession: Prova\nReply to: X")).toEqual({ text: "Ciao", fromAgent: "Prova" });
  expect(splitAgentFooter("Message from another agent\nAgent: Claude\nSession: Cell-agent\nReply to: S67:P:G\n\n/effort high")).toEqual({
    text: "/effort high",
    fromAgent: "Cell-agent",
  });
  expect(splitAgentFooter("solo testo")).toEqual({ text: "solo testo" });
});

// ------------------------------------------------------------------ impostazioni
import { settingValue } from "./settings.ts";

test("impostazioni: valori controllati sul catalogo", () => {
  expect(settingValue({ type: "boolean" }, true)).toBe("true");
  expect(() => settingValue({ type: "boolean" }, "true")).toThrow("vero o falso");
  const opts = [{ label: "Chat", value: "chat" }, { label: "Terminal", value: "terminal" }];
  expect(settingValue({ type: "enum", options: opts }, "terminal")).toBe("terminal");
  expect(() => settingValue({ type: "enum", options: opts }, "--evil")).toThrow("non tra quelli possibili");
  expect(settingValue({ type: "number", min: 50, max: 100 }, 75)).toBe("75");
  expect(() => settingValue({ type: "number", min: 50, max: 100 }, 120)).toThrow("tra 50 e 100");
  expect(settingValue({ type: "number", options: [{ label: "1×", value: "1" }, { label: "2×", value: "2" }] }, "2")).toBe("2");
  expect(() => settingValue({ type: "number", options: [{ label: "1×", value: "1" }] }, 3)).toThrow("non tra quelli possibili");
  expect(settingValue({ type: "string" }, "Alice")).toBe("Alice");
  expect(() => settingValue({ type: "string" }, "--flag")).toThrow("non può cominciare con -");
});

test("richieste di segreti: solo quelle in attesa e non scadute, senza altri campi", () => {
  const doc = toDoc({
    secretRequests: [
      { id: "a1", label: "Token", reason: "per il deploy", status: "pending", expiresAtMs: Date.now() + 60_000 },
      { id: "b2", label: "Vecchio", status: "declined" },
      { id: "c3", label: "Scaduto", status: "pending", expiresAtMs: Date.now() - 1 },
    ],
    messages: [],
  });
  expect(doc.secretRequests.map((r) => r.id)).toEqual(["a1"]);
  expect(doc.secretRequests[0]).toMatchObject({ label: "Token", reason: "per il deploy", acceptsReference: false });
});

import { problemOf, toSession } from "./inventory.ts";

test("agente in rosso: il motivo di Ghostex in due parole, non un errore generico", () => {
  const at = "2026-12-17T14:20:00.000Z";
  const label = (blockedReason: string) => problemOf({ blockedSince: at, blockedReason }).label;
  expect(label("Blocked: every account is out of usage. It carries on when one has room.")).toBe("Limite finito");
  expect(label("Blocked: it hit its usage limit and Ghostex couldn't move it to an account with room.")).toBe("Limite finito");
  expect(problemOf({ blockedSince: at, blockedReason: "Blocked: quota reached (resets in 1h 5m). Open to wait for reset, switch model, or dismiss." }).note).toBe("ha finito il limite di utilizzo, si libera tra 1h 5m");
  expect(label("Blocked: its account's sign-in stopped working.")).toBe("Accesso scaduto");
  expect(label("Stopped: this computer was running out of memory. Open it to see what was stopped and resume it.")).toBe("Fermato");
  expect(label("Stopped when Ghostex closed")).toBe("Interrotto");
  expect(label("Blocked: it stopped on an error Ghostex couldn't get past.")).toBe("Errore");
  expect(problemOf({ blockedSince: at, blockedReason: "Blocked: something new." })).toEqual({ label: "Bloccato", note: "something new." });
  expect(problemOf({ stuckSince: at })).toMatchObject({ label: "Non si muove" });
  expect(toSession({ sessionId: "G1", agent: "claude", activity: "working", stuckSince: at })).toMatchObject({ indicator: "failed", problem: "Non si muove", needsYou: false });
  expect(toSession({ sessionId: "G1", agent: "claude", activity: "working" }).problem).toBeNull();
});

import { isOurs, serviceEnv } from "./cell.ts";
import { isModel, languageName } from "./install.ts";
import { parseLanguages } from "./paths.ts";
import { mkdtempSync, symlinkSync, writeFileSync as writeFile } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

test("installazione: le variabili dell'hub restano da un service all'altro, finché non le cambi", () => {
  const prev = { HUB_PORT: "9000", HUB_LAN: "1", WHISPER_LANG: "en", PATH: "/vecchio" };
  expect(serviceEnv(prev, {}, undefined, "/bin")).toEqual({ PATH: "/bin", HUB_PORT: "9000", HUB_LAN: "1", WHISPER_LANG: "en" });
  expect(serviceEnv(prev, { WHISPER_LANG: "" }, false, "/bin")).toEqual({ PATH: "/bin", HUB_PORT: "9000" });
  expect(serviceEnv({}, { HUB_PORT: "8000", HOME: "/x" }, true, "/bin")).toEqual({ PATH: "/bin", HUB_PORT: "8000", HUB_LAN: "1" });
});

test("installazione: la lingua del Mac, il modello intero, il nostro comando cell", () => {
  expect(parseLanguages('(\n    "it-IT",\n    "en-IT"\n)\n')).toBe("it");
  expect(parseLanguages("(\n    en\n)\n")).toBe("en");
  expect(parseLanguages('(\n    "zh-Hans-CN"\n)')).toBe("zh");
  expect(parseLanguages("")).toBeNull();
  expect(languageName("it")).toBe("italiano");
  expect(languageName("auto")).toBe("riconosciuta ogni volta");

  const d = mkdtempSync(joinPath(tmpdir(), "cell-install-"));
  const good = joinPath(d, "ok.bin");
  writeFile(good, Buffer.concat([Buffer.from("lmgg"), Buffer.alloc(31_000_000)]));
  writeFile(joinPath(d, "html.bin"), Buffer.concat([Buffer.from("<!doctype html>"), Buffer.alloc(31_000_000)]));
  writeFile(joinPath(d, "short.bin"), "lmgg");
  expect(isModel(good)).toBe(true);
  expect(isModel(joinPath(d, "html.bin"))).toBe(false);
  expect(isModel(joinPath(d, "short.bin"))).toBe(false);
  expect(isModel(joinPath(d, "manca.bin"))).toBe(false);

  const bin = joinPath(d, "cell");
  writeFile(bin, "#!/bin/bash\n");
  symlinkSync(bin, joinPath(d, "link"));
  expect(isOurs(joinPath(d, "link"), bin)).toBe(true);
  expect(isOurs(good, bin)).toBe(false);
  expect(isOurs(null, bin)).toBe(false);
});
