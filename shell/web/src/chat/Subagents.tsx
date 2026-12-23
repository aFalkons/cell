// I subagenti che Claude lancia da una sessione (strumento Agent), per vederli lavorare:
// - useSubagents: l'elenco dall'hub (GET /api/sessions/<id>/subagents), riletto ogni 3 s finché qualcuno lavora;
// - SubagentStrip: la striscia sotto la testata della chat con chi è al lavoro (e chi ha appena finito);
// - SubagentsSheet: tutti, ad albero (i subagenti di un subagente sotto di lui);
// - SubagentView: la conversazione di un subagente dal vivo, al posto della chat, con Indietro.
// Si usano nella sessione in verticale (SessionView) e nella vista divisa della Plancia (AgentSplit).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { hub, type Session, type Subagent } from "../hub";
import { Icon } from "../icons";
import { Sheet } from "../ui";
import { Transcript } from "./Transcript";
import type { ChatDoc, Item } from "./useChat";
import "../styles/subagents.css";
import { lastStep, since, SUB_STATE as STATE, subTitle, subTone } from "./subagentText";

/**
 * I subagenti di una sessione. `enabled`: la sessione è in vista e ne ha (o la chat ne mostra). Si rilegge ogni
 * 3 s finché qualcuno lavora, ogni 20 s se no; `hint` (il conteggio dell'inventario) fa rileggere subito quando
 * ne parte uno nuovo. Con un hub vecchio (senza /subagents) resta vuoto, senza errori.
 */
export function useSubagents(sessionId: string, enabled: boolean, hint?: { running: number; total: number }): Subagent[] {
  const [list, setList] = useState<Subagent[]>([]);
  useEffect(() => setList([]), [sessionId]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    const load = async () => {
      try {
        const r = await hub.subagents(sessionId);
        if (!alive) return;
        busy = r.items.some((s) => s.state === "work");
        setList(r.items);
      } catch {}
      if (!alive) return;
      const visible = document.visibilityState === "visible";
      t = setTimeout(load, busy && visible ? 3000 : 20_000);
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [sessionId, enabled, hint?.running, hint?.total]);
  return list;
}

/**
 * I subagenti di più agenti insieme (la Plancia, progetto aperto): sessionId → elenco. Solo per chi ne ha
 * (Session.subagents); si rilegge ogni 3 s finché qualcuno lavora, ogni 20 s se no. `paused`: fermo.
 */
export function useSubagentsOf(sessions: Session[], paused = false): Record<string, Subagent[]> {
  const [map, setMap] = useState<Record<string, Subagent[]>>({});
  const withSubs = sessions.filter((s) => s.subagents?.total);
  const ids = withSubs.map((s) => s.id).join(",");
  const hint = withSubs.map((s) => `${s.subagents!.running}/${s.subagents!.total}`).join(",");
  useEffect(() => {
    if (!withSubs.length || paused) return;
    let alive = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const rows = await Promise.all(
        withSubs.map(async (s) => {
          try {
            return [s.id, (await hub.subagents(s.id)).items] as const;
          } catch {
            return [s.id, null] as const;
          }
        }),
      );
      if (!alive) return;
      setMap((m) => {
        const next = { ...m };
        for (const [id, items] of rows) if (items) next[id] = items;
        return next;
      });
      const busy = rows.some(([, items]) => items?.some((x) => x.state === "work"));
      t = setTimeout(load, busy && document.visibilityState === "visible" ? 3000 : 20_000);
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [ids, hint, paused]); // eslint-disable-line react-hooks/exhaustive-deps
  return map;
}

/** Quanto resta in vista sulla Plancia un subagente che ha finito (come card accanto al suo agente). */
export const RECENT_MS = 15 * 60_000;

/**
 * La striscia sotto la testata: chi lavora e chi ha finito negli ultimi 2 minuti. Niente se nessuno, a meno di
 * `always` (vista divisa, dove non ci sono le pillole): allora resta il tasto con tutti i subagenti.
 */
export function SubagentStrip({ list, open, all, now = Date.now(), always = false }: { list: Subagent[]; open: (id: string) => void; all: () => void; now?: number; always?: boolean }) {
  const running = list.filter((s) => s.state === "work");
  const recent = list.filter((s) => s.state !== "work" && now - s.updatedAt < 120_000);
  const shown = [...running, ...recent];
  if (!shown.length && !(always && list.length)) return null;
  return (
    <div className="sub-strip" role="list" aria-label="Subagenti">
      <button className="sub-strip-all" onClick={all} aria-label={`Tutti i subagenti (${list.length})`}>
        <Icon name="agent" size={16} />
        <span>
          <b>{running.length ? `${running.length} al lavoro` : "Subagenti"}</b>
          <small>{list.length === 1 ? "1 in tutto" : `${list.length} in tutto`}</small>
        </span>
      </button>
      {shown.map((s) => (
        <button key={s.id} role="listitem" className={`sub-chip ${subTone(s.state)}`} onClick={() => open(s.id)}>
          <span className="sub-chip-head">
            {s.state === "work" ? <span className="spinner small" /> : <i className="sub-dot" />}
            <b>{subTitle(s)}</b>
          </span>
          <span className="sub-chip-step">{s.state === "work" ? lastStep(s) || "parte…" : `${STATE[s.state]} · ${since(s.updatedAt, now)} fa`}</span>
        </button>
      ))}
    </div>
  );
}

/** In ordine ad albero: ogni subagente seguito dai suoi (quelli che ha lanciato lui). */
function tree(list: Subagent[]): { s: Subagent; level: number }[] {
  const ids = new Set(list.map((s) => s.id));
  const kids = new Map<string, Subagent[]>();
  for (const s of list) if (s.parentId && ids.has(s.parentId)) kids.set(s.parentId, [...(kids.get(s.parentId) ?? []), s]);
  const out: { s: Subagent; level: number }[] = [];
  const walk = (s: Subagent, level: number) => {
    out.push({ s, level });
    for (const k of kids.get(s.id) ?? []) walk(k, level + 1);
  };
  for (const s of list) if (!s.parentId || !ids.has(s.parentId)) walk(s, 0);
  return out;
}

export function SubagentRow({ s, level = 0, onOpen, now = Date.now() }: { s: Subagent; level?: number; onOpen: () => void; now?: number }) {
  const meta = [s.type, s.model, s.background ? "in sottofondo" : "", s.state === "work" ? `da ${since(s.startedAt, now)}` : `${since(s.updatedAt, now)} fa`].filter(Boolean).join(" · ");
  const line = s.state === "work" ? lastStep(s) : s.result ? s.result.replace(/\s+/g, " ") : lastStep(s);
  return (
    <button className={`sub-row ${subTone(s.state)}`} style={{ paddingLeft: 12 + level * 18 }} onClick={onOpen}>
      <span className="sub-row-head">
        {s.state === "work" ? <span className="spinner small" /> : <i className="sub-dot" />}
        <b>{subTitle(s)}</b>
        <small>{STATE[s.state]}</small>
      </span>
      <span className="sub-row-meta">{meta}</span>
      {line && <span className="sub-row-line">{line}</span>}
    </button>
  );
}

export function SubagentsSheet({ list, open, close }: { list: Subagent[]; open: (id: string) => void; close: () => void }) {
  const now = Date.now();
  const running = list.filter((s) => s.state === "work").length;
  return (
    <Sheet title={running ? `Subagenti · ${running} al lavoro` : "Subagenti"} onClose={close}>
      {!list.length && <p className="empty">Nessun subagente in questa sessione.</p>}
      <div className="sub-list">
        {tree(list).map(({ s, level }) => (
          <SubagentRow
            key={s.id}
            s={s}
            level={level}
            now={now}
            onOpen={() => {
              close();
              open(s.id);
            }}
          />
        ))}
      </div>
    </Sheet>
  );
}

/** La conversazione di un subagente: si rilegge ogni 3 s finché lavora (`live`), poi una volta e basta. */
function useSubChat(sessionId: string, agentId: string, live: boolean) {
  const [doc, setDoc] = useState<ChatDoc | null>(null);
  const [older, setOlder] = useState<Item[]>([]);
  const [cursor, setCursor] = useState<{ hasMore: boolean; before: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  useEffect(() => {
    setDoc(null);
    setOlder([]);
    setCursor(null);
    setError(null);
  }, [sessionId, agentId]);
  useEffect(() => {
    let alive = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const d = await hub.subagentChat(sessionId, agentId);
        if (!alive) return;
        setDoc(d);
        setError(null);
      } catch (e) {
        if (alive) setError(e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message);
      }
      if (alive && live) t = setTimeout(load, document.visibilityState === "visible" ? 3000 : 15_000);
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [sessionId, agentId, live]);
  const loadOlder = useCallback(async () => {
    const before = cursor ? cursor.before : (doc?.beforeOffset ?? null);
    if (before == null || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const d = await hub.subagentChat(sessionId, agentId, before);
      setOlder((o) => [...d.items, ...o]);
      setCursor({ hasMore: d.hasMore, before: d.beforeOffset });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  }, [sessionId, agentId, doc?.beforeOffset, cursor, loadingOlder]);
  const recent = new Set(doc?.items.map((i) => i.id));
  // il compito arriva come messaggio "utente": in realtà lo scrive l'agente principale
  const items = [...older.filter((i) => !recent.has(i.id)), ...(doc?.items ?? [])].map((i) => (i.kind === "user" && !i.fromAgent ? { ...i, fromAgent: "l'agente principale" } : i));
  return { doc, items, error, hasMore: cursor ? cursor.hasMore : !!doc?.hasMore, loadOlder, loadingOlder };
}

/**
 * Un subagente aperto: testata con Indietro, chi ha lanciato lui (se ne ha), la sua conversazione dal vivo e in
 * fondo cosa sta facendo. `list`: l'elenco della sessione (stato, figli); `open`: apre un altro subagente.
 */
export function SubagentView({
  sessionId,
  agentId,
  list,
  back,
  open,
  backLabel = "Torna alla chat",
  paused = false,
}: {
  sessionId: string;
  agentId: string;
  list: Subagent[];
  back: () => void;
  open: (id: string) => void;
  backLabel?: string;
  /** non in vista (pannello accanto nella vista divisa): si legge una volta e poi sta fermo */
  paused?: boolean;
}) {
  const sub = list.find((s) => s.id === agentId) ?? null;
  const live = (!sub || sub.state === "work") && !paused;
  const { doc, items, error, hasMore, loadOlder, loadingOlder } = useSubChat(sessionId, agentId, live);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  const children = useMemo(() => list.filter((s) => s.parentId === agentId), [list, agentId]);
  const parent = sub?.parentId ? list.find((s) => s.id === sub.parentId) : null;
  const byId = useMemo(() => new Map(list.map((s) => [s.id, s])), [list]);

  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const last = items[items.length - 1]?.id;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [last, items.length]);
  const onScroll = () => {
    const el = scroller.current;
    if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const title = sub ? subTitle(sub) : "Subagente";
  const meta = sub ? [sub.type, sub.model, sub.background ? "in sottofondo" : ""].filter(Boolean).join(" · ") : doc?.options.model || "";
  return (
    <section className="sub-view" aria-label={`Subagente: ${title}`}>
      <header className="sub-view-head">
        <button className="back" onClick={back} aria-label={backLabel}>
          <Icon name="back" size={22} />
        </button>
        <div className="sub-view-title">
          <b>
            <Icon name="agent" size={15} /> {title}
          </b>
          <span>{[parent ? `subagente di ${subTitle(parent)}` : "subagente", meta].filter(Boolean).join(" · ")}</span>
        </div>
        {sub && (
          <span className={`sub-state ${subTone(sub.state)}`}>
            <i />
            {STATE[sub.state]}
          </span>
        )}
      </header>
      {(children.length > 0 || parent) && (
        <div className="sub-kids">
          {parent && (
            <button className={`sub-kid ${subTone(parent.state)}`} onClick={() => open(parent.id)}>
              ↑ {subTitle(parent)}
            </button>
          )}
          {children.map((k) => (
            <button key={k.id} className={`sub-kid ${subTone(k.state)}`} onClick={() => open(k.id)}>
              {k.state === "work" ? <span className="spinner small" /> : <i className="sub-dot" />}
              {subTitle(k)}
            </button>
          ))}
        </div>
      )}
      {error && <div className="banner">{error}</div>}
      <div className="scroll chat sub-scroll" ref={scroller} onScroll={onScroll}>
        {hasMore && (
          <button className="load-older" onClick={loadOlder} disabled={loadingOlder}>
            {loadingOlder ? "Carico…" : "Messaggi precedenti"}
          </button>
        )}
        {!doc && !error && <p className="empty">Leggo cosa sta facendo…</p>}
        {doc && !items.length && <p className="empty">Ancora niente: è appena partito.</p>}
        <Transcript items={items} subagents={byId} onSubagent={open} />
      </div>
      {sub && (
        <div className={`working-bar sub-foot ${subTone(sub.state)}`}>
          {sub.state === "work" ? <span className="spinner" /> : <i className="sub-dot" />}
          <span>
            {sub.state === "work"
              ? `Al lavoro da ${since(sub.startedAt, now)}${sub.last ? ` · ${lastStep(sub)}` : ""}`
              : sub.state === "done"
                ? `Finito ${since(sub.updatedAt, now)} fa`
                : `Interrotto ${since(sub.updatedAt, now)} fa`}
          </span>
        </div>
      )}
    </section>
  );
}

