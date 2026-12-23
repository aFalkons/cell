/**
 * Motore delle notifiche: guarda l'inventario e, quando una sessione inizia ad aspettarti o finisce,
 * prepara una notifica completa per il telefono: titolo, testo e pulsanti con la richiesta esatta
 * da fare all'hub. La shell Android la mostra così com'è: la logica resta qui.
 *
 * L'app ufficiale su Android non manda notifiche per evento: qui sì,
 * con le risposte direttamente dalla notifica.
 */

import { readChat, type ChatDoc } from "./chat.ts";
import type { Inventory, Session } from "./inventory.ts";

export type NotifyAction = { label: string; path: string; body: unknown };
export type Notification = {
  sessionId: string;
  kind: "question" | "approval" | "attention" | "done";
  title: string;
  body: string;
  /** già in attesa quando il telefono si è collegato: niente suono né vibrazione */
  silent: boolean;
  actions: NotifyAction[];
  /** risposta scritta direttamente nella notifica */
  reply: { path: string; label: string } | null;
};
export type NotifyEvent = { type: "notify"; data: Notification } | { type: "clear"; data: { sessionId: string } };

const answer = (id: string) => `/api/sessions/${id}/answer`;
const message = (id: string) => `/api/sessions/${id}/message`;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Cosa mostrare e quali pulsanti offrire, letti dalla chat (domanda, permesso, ultima risposta). */
export function buildNotification(s: Session, doc: ChatDoc | null, silent: boolean): Notification | null {
  const name = s.title || "Sessione";
  const replyTo = { path: message(s.id), label: "Rispondi" };

  if (s.indicator === "approval" || (doc?.pending?.kind === "approval" && s.needsYou)) {
    const perm = doc?.notice?.permission;
    const detail = perm?.content || (doc?.pending?.kind === "approval" ? doc.pending.detail : "") || s.note || "";
    const choices = doc?.notice?.choices ?? [];
    const yes = choices.find((c) => /^yes\b/i.test(c.label));
    const no = choices.find((c) => /^no\b/i.test(c.label));
    return {
      sessionId: s.id,
      kind: "approval",
      title: `${name} chiede il permesso`,
      body: clip([perm?.subject, detail].filter(Boolean).join("\n"), 300),
      silent,
      actions: [
        { label: "Consenti", path: answer(s.id), body: yes ? { kind: "terminalChoice", choiceIndex: yes.index } : { kind: "approval", allow: true } },
        { label: "Nega", path: answer(s.id), body: no ? { kind: "terminalChoice", choiceIndex: no.index } : { kind: "approval", allow: false } },
      ],
      reply: null,
    };
  }

  if (doc?.pending?.kind === "form" && s.needsYou) {
    const { id, questions } = doc.pending;
    const [q] = questions;
    const simple = questions.length === 1 && !q.multiple && !q.text && q.choices.length <= 3;
    return {
      sessionId: s.id,
      kind: "question",
      title: `${name} ti chiede`,
      body: clip([q.title, q.choices.map((c) => c.label).join(" · ")].filter(Boolean).join("\n"), 300),
      silent,
      actions: simple ? q.choices.map((c, i) => ({ label: clip(c.label, 24), path: answer(s.id), body: { kind: "form", id, selections: [{ indices: [i] }] } })) : [],
      reply: null,
    };
  }

  if (s.indicator === "question" || doc?.pending?.kind === "question") {
    const qs = doc?.pending?.kind === "question" ? doc.pending.questions : [];
    const q = qs[0];
    // Pulsanti solo se è una domanda sola, a scelta singola, con al massimo 3 opzioni (limite di Android)
    const simple = qs.length === 1 && q && !q.multiSelect && q.options.length > 0 && q.options.length <= 3;
    return {
      sessionId: s.id,
      kind: "question",
      title: `${name} ti chiede`,
      body: clip(q ? `${q.question}\n${q.options.map((o) => o.label).join(" · ")}` : (s.note ?? ""), 300),
      silent,
      actions: simple
        ? q.options.map((o, i) => ({ label: clip(o.label, 24), path: answer(s.id), body: { kind: "question", selections: [{ indices: [i] }] } }))
        : [],
      reply: null,
    };
  }

  if (s.done) {
    const last = [...(doc?.items ?? [])].reverse().find((i) => i.kind === "assistant");
    return {
      sessionId: s.id,
      kind: "done",
      title: `${name} ha finito`,
      body: clip(last && "text" in last ? last.text.replace(/\s+/g, " ") : "Turno completato", 300),
      silent,
      actions: [],
      reply: replyTo,
    };
  }

  if (s.needsYou) {
    return { sessionId: s.id, kind: "attention", title: `${name} ti aspetta`, body: s.note ?? "", silent, actions: [], reply: replyTo };
  }
  return null;
}

/** Firma dello stato che merita una notifica: se cambia, si notifica di nuovo. */
const signature = (s: Session) => (s.needsYou || s.done ? `${s.indicator}|${s.done}|${s.note}` : "");

export class Notifier {
  private last = new Map<string, string>();
  private listeners = new Set<(e: NotifyEvent) => void>();
  private first = true;

  constructor(private read: (id: string) => Promise<ChatDoc | null> = (id) => readChat(id, { limit: 20 }).catch(() => null)) {}

  on(fn: (e: NotifyEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: NotifyEvent) {
    for (const l of this.listeners) l(e);
  }

  /** Le notifiche di tutto ciò che aspetta adesso, per un telefono che si è appena collegato (silenziose). */
  async snapshot(inv: Inventory): Promise<Notification[]> {
    const out: Notification[] = [];
    for (const s of inv.sessions.filter((x) => x.needsYou)) {
      const n = buildNotification(s, await this.read(s.id), true);
      if (n) out.push(n);
    }
    return out;
  }

  /** Confronta con l'inventario precedente e manda notify/clear per ciò che è cambiato. */
  async update(inv: Inventory) {
    const seen = new Set<string>();
    for (const s of inv.sessions) {
      seen.add(s.id);
      const sig = signature(s);
      const prev = this.last.get(s.id) ?? "";
      this.last.set(s.id, sig);
      if (this.first || sig === prev) continue;
      if (!sig) {
        this.emit({ type: "clear", data: { sessionId: s.id } });
        continue;
      }
      const n = buildNotification(s, s.needsYou || s.done ? await this.read(s.id) : null, false);
      if (n) this.emit({ type: "notify", data: n });
    }
    for (const id of [...this.last.keys()]) {
      if (!seen.has(id)) {
        this.last.delete(id);
        this.emit({ type: "clear", data: { sessionId: id } });
      }
    }
    this.first = false;
  }
}
