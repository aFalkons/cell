// Vista divisa del telefono girato. A sinistra la card dell'elemento aperto, come la scheda di un browser; a destra
// il suo contenuto. Gli elementi sono quelli del progetto: agenti (la chat), terminali (il terminale vero), server
// (il sito vero, Servers.tsx) e file fissati (da leggere e modificare al volo).
// Scorrendo di lato la card si passa all'elemento dopo o prima, e il pannello di destra scorre insieme, già pronto:
// i pannelli visti restano montati (niente ricarica tornando indietro), e quelli vicini si preparano prima che ci si
// arrivi. Solo la chat in vista resta aggiornata (attesa lunga sull'hub); le due accanto si leggono una volta e poi
// stanno ferme: su http il browser tiene al massimo 6 connessioni per l'hub, e tre stream SSE sono già della Plancia.
// Nessuna mentre la vista è nascosta (`paused`: la Plancia mostra un'altra sezione); i terminali restano collegati.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CodeView } from "../chat/CodeView";
import { Composer } from "../chat/Composer";
import { MessageMenu } from "../chat/MessageMenu";
import { NoticeBanner, PendingCard } from "../chat/PendingCard";
import { SubagentStrip, SubagentsSheet, SubagentView, useSubagents } from "../chat/Subagents";
import { SUBAGENT_TOOLS } from "../chat/subagentText";
import { Transcript } from "../chat/Transcript";
import { useChat, type Item } from "../chat/useChat";
import { hub, type FileView, type Port, type Session, type Subagent } from "../hub";
import { Icon } from "../icons";
import type { Pin } from "../pins";
import { TerminalView } from "../terminal/TerminalView";
import { useBackLayer, useToast } from "../ui";
import { holdUpdates } from "../selfUpdate";
import { WebPane } from "./Servers";
import "../styles/split.css";

/** sub: un subagente dell'agente `s` (list: tutti i suoi subagenti, per lo stato e i figli); web: un server del progetto */
export type SplitItem =
  | { key: string; kind: "agent"; s: Session }
  | { key: string; kind: "term"; s: Session }
  | { key: string; kind: "web"; p: Port }
  | { key: string; kind: "file"; f: Pin }
  | { key: string; kind: "sub"; s: Session; sub: Subagent; list: Subagent[] };

/** La chiave di un subagente fra gli elementi della vista divisa. */
export const subKey = (sessionId: string, subId: string) => `s:${sessionId}:${subId}`;

/** canOpenSub: la Plancia conosce quel subagente (può diventare un elemento); se no si apre dentro la chat. */
export function AgentSplit({
  items,
  current,
  setCurrent,
  card,
  paused = false,
  canOpenSub,
}: {
  items: SplitItem[];
  current: string;
  setCurrent: (key: string) => void;
  card: (it: SplitItem) => ReactNode;
  paused?: boolean;
  canOpenSub?: (sessionId: string, subId: string) => boolean;
}) {
  const tabs = useRef<HTMLDivElement>(null);
  const panes = useRef<HTMLDivElement>(null);
  const index = Math.max(0, items.findIndex((it) => it.key === current));

  // i pannelli già visti restano montati; quelli accanto a quello in vista si preparano
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    setSeen((old) => {
      const want = [items[index - 1], items[index], items[index + 1]].filter(Boolean).map((it) => it!.key);
      if (want.every((k) => old.has(k))) return old;
      return new Set([...old, ...want]);
    });
  }, [index, items]);

  // il pannello di destra segue la card col dito, in proporzione (le due colonne hanno larghezze diverse)
  const at = useRef(index);
  at.current = index;
  /** la larghezza vera di un elemento, con le frazioni di pixel: arrotondando, al decimo il pannello era spostato */
  const itemWidth = (el: HTMLElement | null) => el?.firstElementChild?.getBoundingClientRect().width || el?.clientWidth || 0;
  const follow = () => {
    const l = tabs.current;
    const r = panes.current;
    if (!r) return;
    const w = itemWidth(l);
    // a filo su una card (lo scorrimento si ferma a pixel interi) il pannello va a filo anche lui
    const pos = l && w ? l.scrollLeft / w : at.current;
    r.scrollLeft = (Math.abs(pos - Math.round(pos)) * w < 1 ? Math.round(pos) : pos) * itemWidth(r);
  };
  // all'apertura, e quando l'elemento cambia da fuori (frecce): la card giusta a filo
  useLayoutEffect(() => {
    const l = tabs.current;
    if (l && itemWidth(l) && Math.round(l.scrollLeft / itemWidth(l)) !== index) l.scrollLeft = index * itemWidth(l);
    follow();
  }, [index]);
  // se cambia la misura (tastiera, rotazione) il pannello si riallinea
  useEffect(() => {
    const ro = new ResizeObserver(() => follow());
    if (panes.current) ro.observe(panes.current);
    return () => ro.disconnect();
  }, []);
  // finito lo scorrimento (la card si ferma a filo), l'elemento in vista diventa quello aperto
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onScroll = () => {
    follow();
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const l = tabs.current;
      // nascosta la colonna misura 0: non c'è un elemento in vista da scegliere
      if (!l || !l.clientWidth) return;
      const next = items[Math.min(items.length - 1, Math.max(0, Math.round(l.scrollLeft / itemWidth(l))))];
      if (next && next.key !== current) setCurrent(next.key);
    }, 90);
  };
  const step = (d: 1 | -1) => {
    const l = tabs.current;
    if (l && items[index + d]) l.scrollTo({ left: (index + d) * itemWidth(l), behavior: "smooth" });
  };

  return (
    <div className="sp">
      <aside className="sp-side">
        <div className="sp-tabs" ref={tabs} onScroll={onScroll}>
          {items.map((it) => (
            <div key={it.key} className="sp-tab">
              {card(it)}
            </div>
          ))}
        </div>
        {items.length > 1 && (
          <div className="sp-nav">
            <button onClick={() => step(-1)} disabled={index === 0} aria-label="Elemento prima">
              <Icon name="back" size={16} />
            </button>
            <span>
              {index + 1} di {items.length} · scorri la card
            </span>
            <button onClick={() => step(1)} disabled={index === items.length - 1} aria-label="Elemento dopo">
              <Icon name="right" size={16} />
            </button>
          </div>
        )}
      </aside>
      {/* i pannelli in fila: si muovono solo insieme alla card (a destra il dito scorre il testo, non i pannelli) */}
      <div className="sp-panes" ref={panes}>
        {items.map((it, i) => (
          <div key={it.key} className="sp-pane" aria-hidden={i !== index}>
            {!seen.has(it.key) ? (
              <p className="empty">…</p>
            ) : it.kind === "agent" ? (
              <ChatPane session={it.s} live={!paused && i === index} prepare={!paused && Math.abs(i - index) === 1} openSub={(id) => !!canOpenSub?.(it.s.id, id) && (setCurrent(subKey(it.s.id, id)), true)} />
            ) : it.kind === "sub" ? (
              <section className="sp-chat">
                <SubagentView
                  sessionId={it.s.id}
                  agentId={it.sub.id}
                  list={it.list}
                  back={() => setCurrent(`a:${it.s.id}`)}
                  backLabel={`Torna a ${it.s.title || "l'agente"}`}
                  open={(id) => setCurrent(subKey(it.s.id, id))}
                  paused={paused || i !== index}
                />
              </section>
            ) : it.kind === "term" ? (
              <TerminalView id={it.s.id} />
            ) : it.kind === "web" ? (
              <WebPane p={it.p} />
            ) : (
              <FilePane f={it.f} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * La chat dell'agente: come quella della sessione, in piccolo. `live`: si tiene aggiornata (long-poll).
 * `prepare`: è accanto a quella in vista, si legge una volta sola così scorrendo la trovi già pronta.
 */
/**
 * openSub: apre un subagente come elemento della vista divisa (la sua card accanto a quella dell'agente); false se
 * la Plancia non lo conosce ancora: allora si apre qui, al posto della chat.
 */
function ChatPane({ session, live, prepare, openSub }: { session: Session; live: boolean; prepare: boolean; openSub?: (id: string) => boolean }) {
  const id = session.id;
  const [ready, setReady] = useState(false);
  // spenta resta com'era (useChat tiene l'ultimo documento): tornandoci si vede subito, poi si aggiorna
  const { doc, items, error, hasMore, loadOlder, loadingOlder, refresh } = useChat(id, live || (prepare && !ready));
  useEffect(() => {
    if (doc) setReady(true);
  }, [doc]);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [msgMenu, setMsgMenu] = useState<Extract<Item, { kind: "user" | "assistant" }> | null>(null);
  const openMenu = useCallback((i: Extract<Item, { kind: "user" | "assistant" }>) => setMsgMenu(i), []);
  // i subagenti dell'agente: solo per la chat in vista; quello aperto prende il posto della chat nel pannello
  const [sub, setSub] = useState<string | null>(null);
  const [subSheet, setSubSheet] = useState(false);
  const agentCalls = items.some((i) => i.kind === "tool" && SUBAGENT_TOOLS.has(i.name));
  const subs = useSubagents(id, live && (!!session.subagents || agentCalls), session.subagents);
  const subMap = useMemo(() => new Map(subs.map((s) => [s.id, s])), [subs]);
  useBackLayer(() => setSub(null), live && sub != null);
  const showSub = (sid: string) => {
    if (!openSub?.(sid)) setSub(sid);
  };

  // aprire una sessione che ha finito vale come averla vista (come in SessionView)
  useEffect(() => {
    if (live && session.done) hub.seen(id).catch(() => {});
  }, [id, live, session.done]);

  const last = items[items.length - 1]?.id;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [last, items.length, !!doc?.pending, doc?.notice?.choices.length, subs.length]); // la striscia dei subagenti accorcia la chat
  const onScroll = () => {
    const el = scroller.current;
    if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const working = !!doc?.working || doc?.workingSince != null;
  const waiting = !!doc?.pending || !!doc?.notice?.choices.length;
  const sheet = subSheet && <SubagentsSheet list={subs} open={showSub} close={() => setSubSheet(false)} />;
  if (sub)
    return (
      <section className="sp-chat">
        <SubagentView sessionId={id} agentId={sub} list={subs} back={() => setSub(null)} open={setSub} />
        {sheet}
      </section>
    );
  return (
    <section className="sp-chat" aria-label={`Chat con ${session.title || "l'agente"}`}>
      <SubagentStrip list={subs} open={showSub} all={() => setSubSheet(true)} always />
      {sheet}
      {doc?.notice && !doc.notice.choices.length && <NoticeBanner id={id} notice={doc.notice} working={working} />}
      {error && <div className="banner">{error}</div>}
      <div className="scroll chat sp-scroll" ref={scroller} onScroll={onScroll}>
        {hasMore && (
          <button className="load-older" onClick={loadOlder} disabled={loadingOlder}>
            {loadingOlder ? "Carico…" : "Messaggi precedenti"}
          </button>
        )}
        {!doc && !error && <p className="empty">Carico la chat…</p>}
        <Transcript items={items} onMenu={openMenu} subagents={subMap} onSubagent={showSub} />
        {waiting && <PendingCard key={JSON.stringify([doc?.pending, doc?.notice?.choices])} id={id} pending={doc?.pending ?? null} notice={doc?.notice ?? null} onDone={refresh} />}
      </div>
      {working && !waiting && (
        <div className="working-bar">
          <span className="spinner" />
          <span>Al lavoro</span>
        </div>
      )}
      {!waiting && <Composer id={id} doc={doc} working={working} refresh={refresh} />}
      {msgMenu && <MessageMenu sessionId={id} item={msgMenu} close={() => setMsgMenu(null)} />}
    </section>
  );
}

/**
 * Un file fissato: si legge e si modifica al volo. Si salva sul Mac solo se nessuno l'ha cambiato nel frattempo
 * (POST /api/projects/:id/file, hub/edit.ts); se sì, lo si dice e la modifica resta qui finché non ricarichi.
 */
function FilePane({ f }: { f: Pin }) {
  const toast = useToast();
  const [file, setFile] = useState<FileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [base, setBase] = useState("");
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => {
    setError(null);
    hub.file(f.projectId, f.path).then(
      (v) => {
        setFile(v);
        setBase(v.text ?? "");
        setText(v.text ?? "");
      },
      (e) => setError(e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message),
    );
  }, [f.projectId, f.path]);
  useEffect(load, [load]);

  const editable = file && (file.kind === "text" || file.kind === "markdown" || file.kind === "html");
  const dirty = text !== base;
  // con una modifica non salvata la pagina non si ricarica da sola (selfUpdate.ts): andrebbe persa anche se il
  // campo non ha più il cursore
  useEffect(() => {
    if (!dirty) return;
    holdUpdates(true, "file");
    return () => holdUpdates(false, "file");
  }, [dirty]);
  const save = async () => {
    setSaving(true);
    try {
      const r = await fetch(`/api/projects/${f.projectId}/file`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: f.path, base, text }) });
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(d.error ?? `l'hub ha risposto ${r.status}`);
      setBase(text);
      setError(null);
      toast("Salvato sul Mac");
    } catch (e) {
      setError(e instanceof TypeError ? "Mac non raggiungibile: la modifica resta qui, riprova" : (e as Error).message);
    }
    setSaving(false);
  };
  const name = f.path.split("/").pop() ?? f.path;
  return (
    <section className="sp-file" aria-label={`File ${f.path}`}>
      <div className="sp-file-bar">
        <span className="sp-file-name">
          <b>{name}</b>
          <small>{f.path.split("/").slice(0, -1).join("/") || "cartella principale"}</small>
        </span>
        {editable && !editing && (
          <button className="btn" onClick={() => setEditing(true)}>
            <Icon name="pencil" size={15} /> Modifica
          </button>
        )}
        {editing && (
          <>
            <span className="sp-file-state">{saving ? "Salvo…" : dirty ? "Modificato" : "Salvato"}</span>
            <button className="btn" onClick={() => (dirty ? setText(base) : setEditing(false))}>
              {dirty ? "Annulla" : "Fatto"}
            </button>
            <button className="btn primary" onClick={save} disabled={!dirty || saving}>
              Salva
            </button>
          </>
        )}
        <button className="icon-btn small" onClick={load} aria-label="Ricarica dal Mac" disabled={dirty}>
          <Icon name="refresh" size={16} />
        </button>
      </div>
      {error && <div className="banner">{error}</div>}
      {!file && !error && <p className="empty">Apro il file…</p>}
      {file && editing && (
        <textarea className="sp-editor" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-label={`Testo di ${name}`} />
      )}
      {file && !editing && (
        <div className="scroll sp-file-view">
          {editable ? (
            <CodeView path={file.path} text={text} />
          ) : file.kind === "image" ? (
            <img className="preview-img" src={hub.rawUrl(f.projectId, f.path)} alt={name} />
          ) : (
            <p className="empty">{file.kind === "large" ? "File troppo grande da mostrare qui" : "File non di testo: da qui non si apre"}</p>
          )}
        </div>
      )}
    </section>
  );
}
