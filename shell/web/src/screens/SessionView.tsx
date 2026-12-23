import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Composer } from "../chat/Composer";
import { NoticeBanner, PendingCard } from "../chat/PendingCard";
import { SessionPills } from "../chat/SessionPills";
import { SubagentStrip, SubagentsSheet, SubagentView, useSubagents } from "../chat/Subagents";
import { SUBAGENT_TOOLS } from "../chat/subagentText";
import { SecretCard } from "../chat/SecretCard";
import { MessageMenu } from "../chat/MessageMenu";
import { draftFromLocation } from "../chat/draft";
import type { Item } from "../chat/useChat";
import { Transcript } from "../chat/Transcript";
import { useChat } from "../chat/useChat";
import { hub, useInventory } from "../hub";
import { TerminalView } from "../terminal/TerminalView";
import type { View } from "../App";
import { IconButton, ScreenHeader, useBackLayer } from "../ui";
import { SessionMenu } from "./Sessions";

function elapsed(since: number | null, now: number) {
  if (!since) return "";
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export function SessionView({ id, back, go }: { id: string; back: () => void; go: (v: View) => void }) {
  const { inv } = useInventory();
  const session = inv?.sessions.find((s) => s.id === id);
  const project = inv?.projects.find((p) => p.id === session?.projectId);
  // Le sessioni solo terminale non hanno chat: si apre direttamente il terminale
  const isTerminal = !!session && (session.kind === "terminal" || !session.agent);
  const [tab, setTab] = useState<"chat" | "term">("chat");
  useEffect(() => {
    if (isTerminal) setTab("term");
  }, [isTerminal]);
  const { doc, items, error, hasMore, loadOlder, loadingOlder, refresh } = useChat(id, !isTerminal);
  const scroller = useRef<HTMLElement>(null);
  const atBottom = useRef(true);
  const [showDown, setShowDown] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [sessionMenu, setSessionMenu] = useState(false);
  const [msgMenu, setMsgMenu] = useState<Extract<Item, { kind: "user" | "assistant" }> | null>(null);
  const openMenu = useCallback((i: Extract<Item, { kind: "user" | "assistant" }>) => setMsgMenu(i), []);
  // i subagenti che l'agente ha lanciato: la striscia sotto la testata, l'elenco e quello aperto al posto della chat
  const [sub, setSub] = useState<string | null>(null);
  const [subSheet, setSubSheet] = useState(false);
  const agentCalls = items.some((i) => i.kind === "tool" && SUBAGENT_TOOLS.has(i.name));
  const subs = useSubagents(id, !isTerminal && (!!session?.subagents || agentCalls), session?.subagents);
  const subMap = useMemo(() => new Map(subs.map((s) => [s.id, s])), [subs]);
  const running = subs.filter((s) => s.state === "work").length;
  useBackLayer(() => setSub(null), sub != null);
  useEffect(() => setSub(null), [id]);
  // #/s/<id>?draft=<testo>: il testo va nel composer (senza inviarlo), anche se la sessione è già aperta
  useEffect(() => {
    const read = () => draftFromLocation(id);
    read();
    window.addEventListener("hashchange", read);
    window.addEventListener("popstate", read);
    return () => {
      window.removeEventListener("hashchange", read);
      window.removeEventListener("popstate", read);
    };
  }, [id]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Aprire una sessione che ha finito vale come averla vista
  useEffect(() => {
    if (session?.done) hub.seen(id).catch(() => {});
  }, [id, session?.done]);

  // Nuovi messaggi: si resta in fondo se ci si era; altrimenti compare il pulsante ↓
  const last = items[items.length - 1]?.id;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [last, items.length, !!doc?.pending, doc?.notice?.choices.length, subs.length]); // la striscia dei subagenti accorcia la chat

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setShowDown(!atBottom.current);
  };
  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  const agentName = session && !isTerminal ? (inv?.agents.find((a) => a.id === session.agent)?.name ?? session.agent) : session ? "Terminale" : "";
  const working = !!doc?.working || doc?.workingSince != null;
  // Qualcosa aspetta una risposta: una domanda, un permesso o le righe di scelta del terminale
  const waiting = !!doc?.pending || !!doc?.notice?.choices.length;
  if (sub && tab === "chat")
    return (
      <>
        <SubagentView sessionId={id} agentId={sub} list={subs} back={() => setSub(null)} open={setSub} />
        {subSheet && <SubagentsSheet list={subs} open={setSub} close={() => setSubSheet(false)} />}
      </>
    );
  return (
    <>
      <ScreenHeader
        back={back}
        title={session?.title ?? "…"}
        meta={[project?.name, agentName].filter(Boolean).join(" · ")}
        actions={
          <>
            {!isTerminal && (
              <IconButton
                icon={tab === "chat" ? "terminal" : "open"}
                label={tab === "chat" ? "Passa al terminale" : "Torna alla chat"}
                onClick={() => setTab((t) => (t === "chat" ? "term" : "chat"))}
              />
            )}
            {session && <IconButton icon="more" label="Azioni della sessione" onClick={() => setSessionMenu(true)} />}
          </>
        }
      />

      {sessionMenu && session && <SessionMenu s={session} close={() => setSessionMenu(false)} go={go} onKilled={back} />}
      {tab === "term" ? (
        <TerminalView id={id} />
      ) : (
        <>

      {doc && <SessionPills id={id} doc={doc} subagents={subs.length} running={running} onSubagents={() => setSubSheet(true)} />}
      <SubagentStrip list={subs} open={setSub} all={() => setSubSheet(true)} now={now} />
      {subSheet && <SubagentsSheet list={subs} open={setSub} close={() => setSubSheet(false)} />}
      {doc?.notice && !doc.notice.choices.length && <NoticeBanner id={id} notice={doc.notice} working={working} />}
      {doc?.apiRetry && <div className="banner">{doc.apiRetry}</div>}
      {error && <div className="banner">{error}</div>}

      <main className="scroll chat" ref={scroller} onScroll={onScroll}>
        {hasMore && (
          <button className="load-older" onClick={loadOlder} disabled={loadingOlder}>
            {loadingOlder ? "Carico…" : "Messaggi precedenti"}
          </button>
        )}
        {!doc && !error && <p className="empty">Carico la chat…</p>}
        <Transcript items={items} onMenu={openMenu} subagents={subMap} onSubagent={setSub} />
        {waiting && <PendingCard key={JSON.stringify([doc?.pending, doc?.notice?.choices])} id={id} pending={doc?.pending ?? null} notice={doc?.notice ?? null} onDone={refresh} />}
      </main>

      {showDown && (
        <button className="to-bottom" onClick={toBottom} aria-label="Vai in fondo">
          ↓
        </button>
      )}
      {working && !waiting && (
        <div className="working-bar">
          <span className="spinner" />
          <span>Al lavoro {elapsed(doc?.workingSince ?? null, now)}</span>
        </div>
      )}
      {doc?.secretRequests.map((r) => <SecretCard key={r.id} id={id} req={r} done={refresh} />)}
      {!waiting && <Composer id={id} doc={doc} working={working} refresh={refresh} />}
      {msgMenu && <MessageMenu sessionId={id} item={msgMenu} close={() => setMsgMenu(null)} />}
        </>
      )}
    </>
  );
}
