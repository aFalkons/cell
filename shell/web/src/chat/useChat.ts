// La chat di una sessione, sempre aggiornata: ogni richiesta porta il fingerprint dell'ultima e l'hub
// risponde appena qualcosa cambia (o dopo 20 s). Le pagine più vecchie si aggiungono a richiesta.
import { useCallback, useEffect, useRef, useState } from "react";

export type Hunk = { oldStart: number; newStart: number; heading: string; lines: string[] };
export type ToolItem = {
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
  /** chiamata Agent/Task: il subagente che ha lanciato (hub/chat.ts) */
  agentId?: string;
};
export type Item =
  | { kind: "user"; id: string; at: number | null; text: string; fromAgent?: string }
  | { kind: "assistant"; id: string; at: number | null; text: string }
  | { kind: "reasoning"; id: string; at: number | null; text: string }
  | ToolItem
  | { kind: "image"; id: string; at: number | null; path: string; alt: string };

export type Question = { question: string; header: string; multiSelect: boolean; options: { label: string; description: string }[] };
/** Domanda scritta nella risposta (hub/forms.ts); inline: una sola, un tocco e parte; picked: le scelte consigliate */
export type FormQuestion = {
  key: string;
  tag: string;
  title: string;
  detail: string;
  multiple: boolean;
  text: boolean;
  placeholder: string;
  choices: { label: string; detail: string; value: string; recommended: boolean }[];
  picked: number[];
};
export type Pending =
  | { kind: "question"; questions: Question[] }
  | { kind: "approval"; tool: string; detail: string }
  | { kind: "form"; id: string; title: string; inline: boolean; questions: FormQuestion[] };
/** La prima cosa che chiede, in una riga per le anteprime. */
export const askedBy = (p: Pending | null | undefined) => (p?.kind === "question" ? (p.questions[0]?.question ?? "") : p?.kind === "form" ? (p.questions[0]?.title ?? "") : "");
export type Notice = {
  kind: string;
  title: string;
  detail: string;
  choices: { index: number; label: string }[];
  permission: { source: string; subject: string; content: string; question: string } | null;
};

export type ChatDoc = {
  fingerprint: string;
  working: boolean;
  status: string;
  hasMore: boolean;
  beforeOffset: number | null;
  workingSince: number | null;
  pending: Pending | null;
  notice: Notice | null;
  queue: { id: string; text: string; state: string }[];
  agent: string;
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
  fleet: { id: string; name: string; status: string; model: string; effort: string; task: string; elapsedSeconds: number }[];
  unavailableModes: { value: string; why: string }[];
  secretRequests: { id: string; label: string; reason: string; placeholder: string; expiresAt: number | null; acceptsReference: boolean }[];
  apiRetry: string | null;
  items: Item[];
};

async function fetchChat(id: string, params: Record<string, string>, signal: AbortSignal): Promise<ChatDoc> {
  const q = new URLSearchParams(params).toString();
  const r = await fetch(`/api/sessions/${id}/chat${q ? `?${q}` : ""}`, { signal });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data as ChatDoc;
}

export function useChat(id: string, enabled = true) {
  const [doc, setDoc] = useState<ChatDoc | null>(null);
  const [older, setOlder] = useState<Item[]>([]);
  const [olderCursor, setOlderCursor] = useState<{ hasMore: boolean; before: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const kick = useRef<() => void>(() => {});

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let ctrl = new AbortController();
    let fingerprint = "";
    let wake: (() => void) | null = null;
    kick.current = () => {
      // dopo un'azione: rileggi subito invece di aspettare la fine dell'attesa lunga
      fingerprint = "";
      ctrl.abort();
      wake?.();
    };
    const loop = async () => {
      while (alive) {
        ctrl = new AbortController();
        try {
          const d = await fetchChat(id, fingerprint ? { fingerprint } : {}, ctrl.signal);
          if (!alive) return;
          fingerprint = d.fingerprint;
          setDoc(d);
          setError(null);
        } catch (e) {
          if (!alive) return;
          if ((e as Error).name !== "AbortError") {
            setError((e as Error).message);
            await new Promise<void>((res) => {
              wake = res;
              setTimeout(res, 2000);
            });
          }
        }
      }
    };
    loop();
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [id, enabled]);

  const loadOlder = useCallback(async () => {
    const before = olderCursor ? olderCursor.before : (doc?.beforeOffset ?? null);
    if (before == null || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const d = await fetchChat(id, { before: String(before) }, new AbortController().signal);
      setOlder((o) => [...d.items, ...o]);
      setOlderCursor({ hasMore: d.hasMore, before: d.beforeOffset });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  }, [id, doc?.beforeOffset, olderCursor, loadingOlder]);

  // Le pagine vecchie più la finestra recente, senza doppioni
  const recentIds = new Set(doc?.items.map((i) => i.id));
  const items = [...older.filter((i) => !recentIds.has(i.id)), ...(doc?.items ?? [])];
  const hasMore = olderCursor ? olderCursor.hasMore : !!doc?.hasMore;

  return { doc, items, error, hasMore, loadOlder, loadingOlder, refresh: () => kick.current() };
}
