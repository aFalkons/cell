// Modalità orizzontale: giri il telefono e vedi tutti gli agenti, in card divise per progetto.
// - Ogni progetto: quanti agenti ha, quanti sono al lavoro, chi ti aspetta, chi ha finito, chi è fermo,
//   e l'icona di ogni agente con il colore del suo stato.
// - Tocchi un progetto e vedi le card dei suoi agenti (titolo, stato, da quanto, cosa sta facendo o chiede).
// - Tocchi un agente e la sessione si apre sotto: rigirando il telefono la trovi pronta.
// Quando il telefono è in verticale non disegna niente.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from "react";
import type { View } from "../App";
import { AgentGlyph, agentName, agentTone } from "../agents";
import { canRecord, cell, onPhone } from "../bridge";
import { isTablet } from "../platform";
import { ago, sitesOf, useInventory, useProjectsSummary, type Project, type Session, type Subagent } from "../hub";
import { askedBy, type ChatDoc, type Item, type Pending } from "../chat/useChat";
import { Icon, type IconName } from "../icons";
import { usePins, type Pin } from "../pins";
import { AgentSplit, subKey, type SplitItem } from "./AgentSplit";
import { NewCard, NewSheet } from "./New";
import { applyOrder, useArrange, type Dir } from "./arrange";
import { RECENT_MS, useSubagentsOf } from "../chat/Subagents";
import { fileIcon } from "../screens/Files";
import { siteName, usePreview } from "../screens/Ports";
import { ServerCard, useProjectPorts } from "./Servers";
import { useBackLayer, useToast } from "../ui";
import { VoiceButton } from "./Voice";
import { talkScreen } from "../desk/Talk";
import { lastStep, since, SUB_STATE, subagentBadge, subTitle } from "../chat/subagentText";
import "../styles/board.css";

export type StateKey = "wait" | "err" | "work" | "done" | "idle";
const ORDER: StateKey[] = ["wait", "err", "work", "done", "idle"];

/** Lo stato di un agente in una parola, dal più urgente: ti aspetta, errore (o il suo motivo), al lavoro, finito, fermo. */
export function stateOf(s: Session): { key: StateKey; label: string } {
  if (s.indicator === "approval") return { key: "wait", label: "Permesso" };
  if (s.indicator === "question") return { key: "wait", label: "Domanda" };
  if (s.needsYou) return { key: "wait", label: "Ti aspetta" };
  if (s.indicator === "failed") return { key: "err", label: s.problem ?? "Errore" };
  if (s.indicator === "working") return { key: "work", label: "Al lavoro" };
  if (s.indicator === "background") return { key: "work", label: "In sottofondo" };
  if (s.done || s.indicator === "attention") return { key: "done", label: "Finito" };
  return { key: "idle", label: s.isSleeping ? "Dorme" : s.isParked ? "Parcheggiato" : "Fermo" };
}

const COUNT: Record<StateKey, [string, string]> = {
  wait: ["ti aspetta", "ti aspettano"],
  err: ["bloccato", "bloccati"],
  work: ["al lavoro", "al lavoro"],
  done: ["ha finito", "hanno finito"],
  idle: ["fermo", "fermi"],
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** La parola grande in cima alla card, del colore della card: lo stato più urgente del progetto. */
const HEADLINE: Record<StateKey, string> = { wait: "Ti aspetta", err: "Errore", work: "Al lavoro", done: "Finito", idle: "Fermo" };

type Group = { project: Project; agents: Session[]; terms: Session[]; files: Pin[]; by: Record<StateKey, number>; last: string };

/**
 * Gli agenti (non i terminali) e i file fissati, raggruppati per progetto: prima chi ti aspetta, poi chi lavora
 * di più. Un progetto con solo file fissati c'è lo stesso, in fondo; così quelli in `empty` (appena aggiunti).
 */
export function groupAgents(projects: Project[], sessions: Session[], files: Pin[] = [], empty: string[] = []): Group[] {
  const map = new Map<string, Group>();
  const of = (projectId: string) => {
    let g = map.get(projectId);
    if (!g) {
      const project = projects.find((p) => p.id === projectId) ?? { id: projectId, name: projectId || "Senza progetto", path: "" };
      map.set(projectId, (g = { project, agents: [], terms: [], files: [], by: { wait: 0, err: 0, work: 0, done: 0, idle: 0 }, last: "" }));
    }
    return g;
  };
  for (const f of files) if (projects.some((p) => p.id === f.projectId)) of(f.projectId).files.push(f);
  for (const id of empty) if (projects.some((p) => p.id === id)) of(id);
  for (const s of sessions) {
    // i terminali stanno col loro progetto, ma non contano fra gli agenti (né per il colore della card)
    if (s.kind === "terminal" || !s.agent) {
      of(s.projectId).terms.push(s);
      continue;
    }
    const g = of(s.projectId);
    g.agents.push(s);
    g.by[stateOf(s).key]++;
    if (s.lastAt > g.last) g.last = s.lastAt;
  }
  const rank = (s: Session) => ORDER.indexOf(stateOf(s).key);
  for (const g of map.values()) g.agents.sort((a, b) => rank(a) - rank(b) || b.lastAt.localeCompare(a.lastAt));
  return [...map.values()].sort((a, b) => b.by.wait + b.by.err - (a.by.wait + a.by.err) || b.by.work - a.by.work || b.last.localeCompare(a.last));
}

/** Orizzontale vero del telefono (non la forma della finestra: con la tastiera aperta la pagina si accorcia). */
export function readLandscape(): boolean {
  if (onPhone && screen.orientation) return screen.orientation.type.startsWith("landscape");
  // iPad (Safari si presenta come un Mac, ma ha il touch): girato in orizzontale è una Plancia grande
  if (navigator.maxTouchPoints > 1) return matchMedia("(orientation: landscape)").matches;
  // nel browser del Mac: solo una finestra bassa e larga, come un telefono girato
  return matchMedia("(orientation: landscape) and (max-height: 520px)").matches;
}

/**
 * Sul tablet la Plancia si chiude anche restando in orizzontale (aprendo una sessione intera dalla vista divisa).
 * Si riapre con setPlanciaClosed(false), o da sola girandolo in verticale e poi di nuovo in orizzontale.
 */
let planciaClosed = false;
const closedSubs = new Set<() => void>();
export function setPlanciaClosed(closed: boolean) {
  if (planciaClosed === closed) return;
  planciaClosed = closed;
  for (const f of closedSubs) f();
}
export const isPlanciaClosed = () => planciaClosed;

/** true: la Plancia è aperta (orizzontale, e sul tablet non chiusa a mano). */
export function useLandscape(): boolean {
  const read = () => {
    const l = readLandscape();
    if (!l) planciaClosed = false; // in verticale si dimentica: rigirandolo la Plancia torna
    return l && !planciaClosed;
  };
  const [on, setOn] = useState(read);
  useEffect(() => {
    const update = () => setOn(read());
    screen.orientation?.addEventListener("change", update);
    window.addEventListener("resize", update);
    closedSubs.add(update);
    return () => {
      screen.orientation?.removeEventListener("change", update);
      window.removeEventListener("resize", update);
      closedSubs.delete(update);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return on;
}

export function Board({ go }: { go: (v: View) => void }) {
  return useLandscape() ? <BoardView go={go} /> : null;
}

/**
 * embedded: dentro la Plancia (src/desk), non a tutto schermo; hidden: la Plancia mostra un'altra sezione.
 * show: l'agente toccato in Home o in un widget, da aprire subito (n cambia a ogni tocco); agent null: torna alla
 * panoramica di tutti i progetti (Parla, «fammi vedere i miei agenti»).
 */
export function BoardView({ go, embedded = false, hidden = false, show = null }: { go: (v: View) => void; embedded?: boolean; hidden?: boolean; show?: { agent: string | null; n: number } | null }) {
  const { inv, connected, error } = useInventory();
  const toast = useToast();
  const [openId, setOpenId] = useState<string | null>(null);
  /** l'elemento aperto nella vista divisa (card a sinistra, contenuto a destra): "a:<id>", "t:<id>", "w:<porta>" o "f:<percorso>" */
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const shownN = useRef(0);
  useEffect(() => {
    if (show && show.n !== shownN.current && show.agent === null) {
      shownN.current = show.n;
      setOpenId(null);
      setFocusKey(null);
      return;
    }
    // l'inventario può arrivare dopo: si apre appena l'agente c'è, una volta sola per tocco
    const s = show && show.n !== shownN.current ? inv?.sessions.find((x) => x.id === show.agent) : null;
    if (!s) return;
    shownN.current = show!.n;
    setOpenId(s.projectId);
    setFocusKey(`a:${s.id}`);
  }, [show, inv]);
  useEffect(() => {
    // se stavi scrivendo, la tastiera si chiude: il campo resterebbe nascosto sotto le card
    (document.activeElement as HTMLElement | null)?.blur?.();
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  // Indietro chiude prima il progetto aperto
  useBackLayer(() => setOpenId(null), openId != null && !hidden);
  // …e prima ancora la vista divisa
  useBackLayer(() => setFocusKey(null), focusKey != null && !hidden);

  const pinned = usePins();
  // l'ordine dei progetti scelto da te (tieni premuto e trascina); senza, prima chi ti aspetta
  const [order, setOrder] = useState<string[] | null>(loadOrder);
  // "Nuovo": il foglio aperto, i progetti aggiunti da qui (ancora senza agenti) e la sessione appena nata
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const [fresh, setFresh] = useState<string | null>(null);
  const groups = useMemo(() => (inv ? applyOrder(groupAgents(inv.projects, inv.sessions, pinned, added), (g) => g.project.id, order) : []), [inv, pinned, order, added]);
  const arr = useArrange(
    groups.map((g) => g.project.id),
    (ids) => {
      setOrder(ids);
      saveOrder(ids);
    },
  );
  useBackLayer(() => arr.setArranging(false), arr.arranging && !hidden);
  const open = groups.find((g) => g.project.id === openId) ?? null;
  // i server del progetto aperto (card dopo i terminali), e le porte di tutti i progetti per le loro card
  const servers = useProjectPorts(open?.project.id ?? null, hidden);
  const ports = useProjectsSummary();
  const openSite = usePreview();
  // i subagenti degli agenti del progetto aperto: chi lavora (e chi ha finito da poco) ha la sua card accanto all'agente
  const subsBy = useSubagentsOf(open?.agents ?? [], hidden);
  const shownSubs = (s: Session) =>
    (subsBy[s.id] ?? []).filter((x) => x.state === "work" || now - x.updatedAt < RECENT_MS || subKey(s.id, x.id) === focusKey).slice(0, 12);
  // nascosta (la Plancia mostra un'altra sezione) non rilegge niente: tornandoci ritrovi tutto e si aggiorna
  const previews = usePreviews(
    open
      ? [
          ...open.agents.map((a) => ({ key: a.id, url: `/api/sessions/${a.id}/chat?limit=${previewItems()}`, live: ["work", "wait"].includes(stateOf(a).key) })),
          ...open.agents.flatMap((a) => shownSubs(a).map((x) => ({ key: `sub:${x.id}`, url: `/api/sessions/${a.id}/chat?subagent=${encodeURIComponent(x.id)}&limit=${previewItems()}`, live: x.state === "work" }))),
        ]
      : null,
    hidden,
  );
  const all = groups.flatMap((g) => g.agents);
  const total = { wait: 0, err: 0, work: 0, done: 0, idle: 0 } as Record<StateKey, number>;
  for (const g of groups) for (const k of ORDER) total[k] += g.by[k];

  // il foro della fotocamera e la barra dei gesti, in orizzontale, stanno di lato
  const i = cell.insets();
  const pad = { "--bl": `${Math.max(16, i.left)}px`, "--br": `${Math.max(16, i.right)}px` } as CSSProperties;

  // gli elementi del progetto aperto, nell'ordine delle colonne: agenti, terminali, server, file fissati
  const items: SplitItem[] = open
    ? [
        ...open.agents.flatMap((s): SplitItem[] => [
          { key: `a:${s.id}`, kind: "agent", s },
          ...shownSubs(s).map((sub) => ({ key: subKey(s.id, sub.id), kind: "sub" as const, s, sub, list: subsBy[s.id] ?? [] })),
        ]),
        ...open.terms.map((s) => ({ key: `t:${s.id}`, kind: "term" as const, s })),
        ...servers.map((p) => ({ key: `w:${p.port}`, kind: "web" as const, p })),
        ...open.files.map((f) => ({ key: `f:${f.path}`, kind: "file" as const, f })),
      ]
    : [];
  const focus = focusKey ? (items.find((it) => it.key === focusKey) ?? null) : null;
  // a Parla: dove sei dentro gli Agenti, così «fammi vedere tutti» e «questo» si capiscono
  const focusName = focus && (focus.kind === "agent" || focus.kind === "term") ? focus.s.title : null;
  useEffect(() => {
    if (!embedded || hidden) return;
    const base = "la sezione Agenti della Plancia";
    talkScreen(open ? `${base}, dentro il progetto «${open.project.name}»${focusName ? `, con aperto «${focusName}»` : ""} (non la panoramica di tutti)` : `${base}, la panoramica di tutti i progetti`);
  }, [embedded, hidden, open?.project.name, focusName]); // eslint-disable-line react-hooks/exhaustive-deps
  // la card appena nata compare quando arriva l'inventario: la fila ci scorre sopra e per un po' è evidenziata
  const freshHere = !!fresh && items.some((it) => (it.kind === "agent" || it.kind === "term") && it.s.id === fresh);
  useEffect(() => {
    if (!freshHere) return;
    // un attimo dopo: appena la card entra nella fila il browser si riaggancia a quella di prima (scroll-snap)
    const go = setTimeout(() => document.querySelector(".bd-row .bd-fresh")?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" }), 120);
    const t = setTimeout(() => setFresh(null), 4000);
    return () => {
      clearTimeout(go);
      clearTimeout(t);
    };
  }, [freshHere]);
  /**
   * dalla vista divisa, toccando la card l'elemento si apre anche intero sotto: sul telefono lo trovi rigirandolo,
   * sul tablet la Plancia si chiude e lo vedi subito
   */
  const openUnder = (it: SplitItem) => {
    if (it.kind === "web") return openSite(it.p.port); // il sito è già qui a destra: la card lo apre in una scheda
    if (it.kind === "file") go({ name: "files", projectId: it.f.projectId, dir: it.f.path.split("/").slice(0, -1).join("/") || undefined, file: it.f.path });
    else go({ name: "session", id: it.s.id }); // un subagente: la sessione del suo agente (lì c'è la striscia)
    if (isTablet && embedded) setPlanciaClosed(true);
    else toast("Aperto anche in verticale: gira il telefono per vederlo intero");
  };
  const cardOf = (it: SplitItem, inSplit: boolean) => {
    const onOpen = () => (inSplit ? openUnder(it) : setFocusKey(it.key));
    // sul telefono il sito si apre in una WebView a parte (Servers.tsx), non nella vista divisa
    if (it.kind === "web") return <ServerCard key={it.key} p={it.p} thumb={!inSplit && !hidden} onOpen={onPhone ? () => openSite(it.p.port) : onOpen} />;
    if (it.kind === "file") return <FileCard key={it.key} f={it.f} onOpen={onOpen} />;
    if (it.kind === "term") return <TermCard key={it.key} s={it.s} now={now} onOpen={onOpen} fresh={it.s.id === fresh} />;
    if (it.kind === "sub") return <SubCard key={it.key} parent={it.s} sub={it.sub} list={it.list} now={now} preview={previews[`sub:${it.sub.id}`]} onOpen={onOpen} />;
    return <AgentCard key={it.key} s={it.s} now={now} all={inv?.sessions ?? []} preview={previews[it.s.id]} onOpen={onOpen} voice={!inSplit && canRecord} fresh={it.s.id === fresh} />;
  };
  const focusTitle = !focus ? "" : focus.kind === "web" ? siteName(focus.p) : focus.kind === "file" ? (focus.f.path.split("/").pop() ?? focus.f.path) : focus.kind === "sub" ? subTitle(focus.sub) : focus.s.title || "Sessione senza titolo";
  const focusMeta =
    !focus || !open
      ? ""
      : focus.kind === "web"
        ? `${open.project.name} · server sulla porta ${focus.p.port}`
        : focus.kind === "file"
          ? `${open.project.name} · file fissato`
          : focus.kind === "term"
            ? `${open.project.name} · terminale`
            : focus.kind === "sub"
              ? `${open.project.name} · subagente di ${focus.s.title || agentName(focus.s.agent)} · ${SUB_STATE[focus.sub.state]}`
              : `${open.project.name} · ${agentName(focus.s.agent)} · ${stateOf(focus.s).label.toLowerCase()}`;

  return (
    <div className={`board${embedded ? " in-desk" : ""}`} style={pad} role={embedded ? undefined : "dialog"} aria-label="Agenti">
      {arr.arranging && !open ? (
        <header className="bd-head bd-arranging">
          <Icon name="move" size={20} className="bd-logo" />
          <div className="bd-title">
            <b>Sposta i progetti</b>
            <span>
              {arr.selected
                ? `${groups.find((g) => g.project.id === arr.selected)?.project.name ?? ""}: usa le frecce, o trascinalo`
                : "Trascina un progetto dove vuoi, o toccalo e usa le frecce"}
            </span>
          </div>
          {arr.selected && (
            <span className="bd-arrows" role="group" aria-label="Sposta il progetto scelto">
              {(arr.twoRows ? (["left", "up", "down", "right"] as Dir[]) : (["left", "right"] as Dir[])).map((d) => (
                <button key={d} className="bd-tool" disabled={!arr.avail[d]} onClick={() => arr.step(d)} aria-label={STEP_LABEL[d]}>
                  <Icon name={d} size={20} />
                </button>
              ))}
            </span>
          )}
          {order && (
            <button
              className="bd-tool bd-tool-text"
              onClick={() => {
                setOrder(null);
                saveOrder(null);
                toast("Ordine automatico: prima chi ti aspetta");
              }}
            >
              Automatico
            </button>
          )}
          <button className="bd-tool bd-tool-text bd-done" onClick={() => arr.setArranging(false)}>
            Fatto
          </button>
        </header>
      ) : (
        <header className="bd-head">
          {focus ? (
            <button className="bd-back" onClick={() => setFocusKey(null)} aria-label={`Torna a ${open?.project.name ?? "il progetto"}`}>
              <Icon name="back" size={20} />
            </button>
          ) : open ? (
            <button className="bd-back" onClick={() => setOpenId(null)} aria-label="Tutti i progetti">
              <Icon name="back" size={20} />
            </button>
          ) : (
            <Icon name="layers" size={20} className="bd-logo" />
          )}
          <div className="bd-title">
            <b>{focus ? focusTitle : open ? open.project.name : "Agenti"}</b>
            <span>
              {focus ? focusMeta : open ? summary(open.agents.length, open.by, open.files.length, open.terms.length, servers.length) : summary(all.length, total)}
              {!connected && (inv ? " · Mac non raggiungibile" : error ? " · Mac non raggiungibile" : " · collego…")}
            </span>
          </div>
          {!open && groups.length > 1 && (
            <button className="bd-tool" onClick={() => arr.setArranging(true)} aria-label="Sposta i progetti">
              <Icon name="move" size={18} />
            </button>
          )}
          {inv && !focus && (
            <button className="bd-tool" onClick={() => setAdding(true)} aria-label="Nuovo agente o nuovo progetto">
              <Icon name="plus" size={20} />
            </button>
          )}
          <Clock now={now} />
        </header>
      )}

      {!inv && <div className="bd-empty">{error ? "Mac non raggiungibile: gli agenti compaiono appena risponde." : "Chiedo al Mac gli agenti…"}</div>}
      {inv && !groups.length && <div className="bd-empty">Nessun agente aperto sul Mac.</div>}
      {inv && !open && (
        <Row
          key="projects"
          className={arr.arranging ? "bd-arrange arranging" : "bd-arrange"}
          props={arr.rowProps}
          tail={arr.arranging ? null : <NewCard onOpen={() => setAdding(true)} />}
          items={arr.order.flatMap((id) => {
            const g = groups.find((x) => x.project.id === id);
            if (!g) return [];
            return [
              <ProjectCard
                key={id}
                g={g}
                ports={sitesOf(ports[id])}
                mode={arr.picked === id ? "picked" : arr.selected === id ? "selected" : arr.arranging ? "arranging" : undefined}
                onOpen={() => {
                  // dentro "Sposta" un tocco sceglie il progetto per le frecce invece di aprirlo
                  if (arr.arrangingRef.current) arr.setSelected(id);
                  else setOpenId(id);
                }}
              />,
            ];
          })}
        />
      )}
      {open && focus && (
        <AgentSplit
          items={items}
          current={focus.key}
          setCurrent={setFocusKey}
          card={(it) => cardOf(it, true)}
          paused={hidden}
          canOpenSub={(sid, subId) => !!subsBy[sid]?.some((x) => x.id === subId)}
        />
      )}
      {open && !focus && <Row key={open.project.id} items={items.map((it) => cardOf(it, false))} tail={<NewCard onOpen={() => setAdding(true)} />} />}
      {adding && !hidden && (
        <NewSheet
          project={open?.project ?? null}
          close={() => setAdding(false)}
          onProject={(id) => {
            setAdded((l) => [...l, id]);
            setFocusKey(null);
            setOpenId(id);
          }}
          onCreated={(projectId, sessionId) => {
            setFocusKey(null);
            setOpenId(projectId);
            setFresh(sessionId);
          }}
        />
      )}
    </div>
  );
}

/**
 * Le card in una riga sola, alte quanto lo schermo: una colonna per progetto (o per agente). Quelle che non
 * entrano si vedono scorrendo di lato; l'ultima a destra si vede a metà, così si capisce che ce ne sono altre.
 * Sul tablet in orizzontale (board.css, data-ff) da 4 card in su vanno su due file, una sopra e una sotto:
 * --cols colonne in vista (fino a 4, e un pezzo della quinta se ce ne sono altre da scorrere).
 * tail: la card "Nuovo", stretta, dopo le altre. Su due file riempie il posto vuoto quando le card sono dispari,
 * altrimenti ha una colonna sua (tail-col).
 */
function Row({
  items,
  tail,
  className,
  props,
}: {
  items: ReactNode[];
  tail?: ReactNode;
  className?: string;
  props?: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> };
}) {
  if (!items.length && !tail) return null;
  const n = items.length;
  const cols = n > 8 ? 4.25 : Math.max(2, Math.ceil(n / 2));
  const tailCol = !!tail && n >= 4 && n % 2 === 0 ? (n > 8 ? " tail-far" : " tail-col") : "";
  return (
    <div {...props} className={`bd-row${n >= 4 ? " two" : ""}${tailCol}${className ? ` ${className}` : ""}`} style={{ "--cols": cols } as CSSProperties}>
      {items}
      {tail}
    </div>
  );
}

const STEP_LABEL: Record<Dir, string> = { left: "Sposta a sinistra", right: "Sposta a destra", up: "Sposta su", down: "Sposta giù" };
/** l'ordine dei progetti nella Plancia, su questo dispositivo (telefono e iPad hanno file diverse) */
const ORDER_KEY = "cell.boardOrder";
function loadOrder(): string[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "null") as unknown;
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
  } catch {
    return null;
  }
}
function saveOrder(ids: string[] | null) {
  try {
    if (ids) localStorage.setItem(ORDER_KEY, JSON.stringify(ids));
    else localStorage.removeItem(ORDER_KEY);
  } catch {}
}

function summary(n: number, by: Record<StateKey, number>, files = 0, terms = 0, servers = 0) {
  return [plural(n, "agente", "agenti"), terms ? plural(terms, "terminale", "terminali") : "", servers ? `${servers} server` : "", files ? plural(files, "file fissato", "file fissati") : "", ...ORDER.filter((k) => by[k] && k !== "idle").map((k) => plural(by[k], ...COUNT[k]))].filter(Boolean).join(" · ");
}

function Clock({ now }: { now: number }) {
  return <span className="bd-clock">{new Date(now).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}</span>;
}

/** mode: dentro "Sposta i progetti" (arranging), scelta per le frecce (selected), presa col dito (picked) */
function ProjectCard({ g, ports, onOpen, mode }: { g: Group; ports: number[]; onOpen: () => void; mode?: "arranging" | "selected" | "picked" }) {
  const n = g.agents.length;
  const top = ORDER.find((k) => g.by[k] && k !== "idle") ?? "idle";
  // la frase più urgente: cosa chiede chi ti aspetta, o cosa fa chi lavora
  const said = g.agents.find((s) => s.note && (stateOf(s).key === "wait" || stateOf(s).key === "err")) ?? g.agents.find((s) => s.note && stateOf(s).key === "work");
  // un solo motivo: lo dice la parola grande ("Limite finito"); motivi diversi: "Errore"
  const why = top === "err" ? [...new Set(g.agents.filter((s) => stateOf(s).key === "err").map((s) => stateOf(s).label))] : [];
  const subs = g.agents.reduce((n, s) => n + (s.subagents?.running ?? 0), 0);
  return (
    <button
      className={`bd-card bd-project st-${top}${mode ? ` ${mode}` : ""}`}
      data-pid={g.project.id}
      onClick={onOpen}
      aria-pressed={mode === "selected" || mode === "picked" ? true : undefined}
    >
      <span className="bd-card-head">
        <span className="bd-name">{g.project.name}</span>
        <span className="bd-count" aria-label={plural(n, "agente", "agenti")}>
          {n}
        </span>
      </span>
      <span className="bd-headline">{!n ? "Nessun agente" : top === "idle" ? (n === 1 ? "Fermo" : "Tutti fermi") : why.length === 1 ? why[0] : HEADLINE[top]}</span>
      <span className="bd-bar" aria-hidden>
        {ORDER.map((k) => (g.by[k] ? <i key={k} className={`st-${k}`} style={{ flexGrow: g.by[k] }} /> : null))}
      </span>
      <span className="bd-states">
        {ORDER.map((k) =>
          g.by[k] ? (
            <span key={k} className={`bd-state st-${k}`}>
              <i />
              {plural(g.by[k], ...COUNT[k])}
            </span>
          ) : null,
        )}
      </span>
      {subs > 0 && (
        <span className="bd-subs">
          <i className="bd-spin" aria-hidden />
          {subs} {subs === 1 ? "subagente" : "subagenti"} al lavoro
        </span>
      )}
      <span className="bd-faces">
        {g.agents.slice(0, 10).map((s) => (
          <AgentMark key={s.id} s={s} size={32} />
        ))}
        {n > 10 && <span className="bd-more">+{n - 10}</span>}
      </span>
      {(g.files.length > 0 || g.terms.length > 0 || ports.length > 0) && (
        <span className="bd-files">
          {ports.length > 0 && (
            <span className="bd-file">
              <Icon name="globe" size={14} />
              <span>{ports.map((x) => `:${x}`).join(" ")}</span>
            </span>
          )}
          {g.terms.length > 0 && (
            <span className="bd-file">
              <Icon name="terminal" size={14} />
              <span>{plural(g.terms.length, "terminale", "terminali")}</span>
            </span>
          )}
          {g.files.slice(0, 3).map((f) => (
            <span key={f.path} className="bd-file">
              <Icon name={fileIcon(f.path)} size={14} />
              <span>{f.path.split("/").pop()}</span>
            </span>
          ))}
          {g.files.length > 3 && <span className="bd-more">e altri {g.files.length - 3} file</span>}
        </span>
      )}
      {said && (
        <span className="bd-said">
          <b>{said.title || "Sessione"}</b> {said.note}
        </span>
      )}
    </button>
  );
}

/** Un terminale del progetto, come colonna dopo gli agenti: un tocco lo apre nella vista divisa. */
function TermCard({ s, now, onOpen, fresh }: { s: Session; now: number; onOpen: () => void; fresh?: boolean }) {
  const busy = s.indicator === "working" || s.indicator === "background";
  return (
    <button className={`bd-card bd-filecard bd-termcard st-file${fresh ? " bd-fresh" : ""}`} onClick={onOpen}>
      <span className="bd-agent-head">
        <span className="bd-file-mark">
          <Icon name="terminal" size={22} />
        </span>
        <b className="bd-agent-name">Terminale</b>
      </span>
      <span className="bd-headline">{s.title || "Terminale"}</span>
      <span className="bd-said">{busy ? "sta lavorando" : `fermo da ${ago(s.lastAt, now) || "poco"}`}</span>
    </button>
  );
}

/** Un file fissato, come colonna fra gli agenti del progetto: un tocco lo apre nella vista divisa. */
function FileCard({ f, onOpen }: { f: Pin; onOpen: () => void }) {
  const name = f.path.split("/").pop() ?? f.path;
  const dir = f.path.split("/").slice(0, -1).join("/");
  return (
    <button className="bd-card bd-filecard st-file" onClick={onOpen}>
      <span className="bd-agent-head">
        <span className="bd-file-mark">
          <Icon name={fileIcon(name)} size={22} />
        </span>
        <b className="bd-agent-name">File fissato</b>
      </span>
      <span className="bd-headline">{name}</span>
      <span className="bd-said">{dir || "cartella principale del progetto"}</span>
    </button>
  );
}

/**
 * Un subagente, come colonna subito dopo il suo agente: cosa gli ha chiesto, lo stato, chi l'ha lanciato e
 * l'anteprima dei suoi passi. Un tocco lo apre nella vista divisa (a destra la sua conversazione dal vivo).
 */
function SubCard({ parent, sub, list, now, preview, onOpen }: { parent: Session; sub: Subagent; list: Subagent[]; now: number; preview?: Preview; onOpen: () => void }) {
  const key = sub.state === "work" ? "work" : sub.state === "done" ? "done" : "idle";
  const boss = sub.parentId ? list.find((x) => x.id === sub.parentId) : null;
  const when = sub.state === "work" ? since(sub.startedAt, now) : since(sub.updatedAt, now);
  // il compito arriva come messaggio "utente": lo scrive l'agente principale, non tu
  const log: Preview | undefined =
    preview && "items" in preview ? { ...preview, items: preview.items.map((i) => (i.kind === "user" && !i.fromAgent ? { ...i, fromAgent: "principale" } : i)) } : preview;
  return (
    <button className={`bd-card bd-agent bd-subcard st-${key}`} onClick={onOpen}>
      <span className="bd-agent-head">
        <span className={`bd-mark bd-sub-mark st-${key}`} style={{ width: 34, height: 34 }} aria-hidden>
          ◆
        </span>
        <span className="bd-agent-id">
          <b className="bd-agent-name">Subagente</b>
          <span className="bd-chip">
            <i />
            {SUB_STATE[sub.state]}
            {when && <small>{when}</small>}
          </span>
        </span>
      </span>
      <span className="bd-agent-title">{subTitle(sub)}</span>
      <MiniLog preview={log ?? (sub.last ? undefined : { items: [], pending: null, working: false })} />
      <span className="bd-agent-meta">
        {boss ? `di ${subTitle(boss)}` : `di ${parent.title || agentName(parent.agent)}`}
        {sub.type ? ` · ${sub.type}` : ""}
        {sub.model ? ` · ${sub.model}` : ""}
        {sub.state === "work" && sub.last ? ` · ${lastStep(sub)}` : ""}
      </span>
    </button>
  );
}

/**
 * L'agente dentro il progetto: card neutra, lo stato in una pillolina, e l'anteprima di cosa sta facendo.
 * fresh: appena creato da "Nuovo", evidenziato per qualche secondo.
 */
function AgentCard({ s, now, all, preview, onOpen, voice = true, fresh }: { s: Session; now: number; all: Session[]; preview?: Preview; onOpen: () => void; voice?: boolean; fresh?: boolean }) {
  const st = stateOf(s);
  const when = st.key === "work" ? ago(s.workingSince || s.lastAt, now) : ago(s.lastAt, now);
  const boss = s.coordinatorId ? all.find((x) => x.id === s.coordinatorId) : null;
  const meta = [s.role === "coordinator" ? "coordinatore" : "", boss ? `worker di ${boss.title || "un coordinatore"}` : "", s.queued ? `${s.queued} in coda` : "", s.sendFailed ? "invio fallito" : ""].filter(Boolean);
  const subs = subagentBadge(s.subagents);
  const body = (
      <button className={`bd-card bd-agent st-${st.key}${fresh ? " bd-fresh" : ""}`} onClick={onOpen}>
        <span className="bd-agent-head">
          <AgentMark s={s} size={34} />
          <span className="bd-agent-id">
            <b className="bd-agent-name">{agentName(s.agent)}</b>
            <span className="bd-chip">
              <i />
              {st.label}
              {when && <small>{when}</small>}
            </span>
          </span>
        </span>
        <span className="bd-agent-title">
          {s.role === "coordinator" && <Icon name="crown" size={13} className="bd-crown" />}
          {s.title || "Sessione senza titolo"}
        </span>
        <MiniLog s={s} preview={preview} />
        {subs && (
          <span className="bd-subs">
            <i className="bd-spin" aria-hidden />
            {subs}
          </span>
        )}
        {meta.length > 0 && <span className="bd-agent-meta">{meta.join(" · ")}</span>}
      </button>
  );
  // nella vista divisa niente vocale: c'è il composer della chat, con il suo microfono. Fuori dal telefono (iPad,
  // browser del Mac) neanche: registra il servizio nativo di Android (cell.startRecording)
  if (!voice) return body;
  return (
    <div className="bd-slot">
      {body}
      {/* il vocale: accanto alla card, non dentro (un bottone non sta in un bottone) */}
      <VoiceButton s={s} mark={<AgentMark s={s} size={40} />} />
    </div>
  );
}

type Preview = { items: Item[]; pending: Pending | null; working: boolean } | { error: string };
/** righe dell'anteprima (e passi da chiedere per averle): sul tablet le card sono più grandi; quelle in più restano
 *  comunque tagliate in alto */
const onTabletForm = () => !!document.documentElement.dataset.ff?.startsWith("tablet");
const previewItems = () => (onTabletForm() ? 24 : 16);
const previewLines = () => (onTabletForm() ? 14 : 9);

type PreviewTarget = { key: string; url: string; live: boolean };
/**
 * Gli ultimi passi di ogni agente del progetto aperto (GET /api/sessions/<id>/chat?limit=…) e dei suoi subagenti in
 * vista (…&subagent=<id>). Chi lavora o ti aspetta (`live`) si rilegge ogni 8 secondi; gli altri una volta sola,
 * tanto non cambiano. `paused`: si tiene quello che ha e non rilegge; quando riparte rilegge tutti, perché nel
 * frattempo qualcuno può aver cambiato stato.
 */
function usePreviews(targets: PreviewTarget[] | null, paused = false): Record<string, Preview> {
  const [map, setMap] = useState<Record<string, Preview>>({});
  const ids = targets?.map((t) => `${t.key}${t.live ? "*" : ""}`).join(",") ?? "";
  useEffect(() => {
    if (!targets?.length || paused) return;
    let live = true;
    const load = (list: PreviewTarget[]) =>
      Promise.all(
        list.map(async (t) => {
          try {
            const r = await fetch(t.url);
            const d = (await r.json()) as ChatDoc & { error?: string };
            if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
            return [t.key, { items: d.items ?? [], pending: d.pending ?? null, working: !!d.working }] as const;
          } catch (e) {
            return [t.key, { error: e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message }] as const;
          }
        }),
      ).then((rows) => live && setMap((m) => ({ ...m, ...Object.fromEntries(rows) })));
    void load(targets);
    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void load(targets.filter((x) => x.live));
    }, 8000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [ids, paused]); // eslint-disable-line react-hooks/exhaustive-deps
  return map;
}

const TOOL_ICON: Record<string, IconName> = {
  Bash: "terminal",
  Edit: "pencil",
  MultiEdit: "pencil",
  Write: "pencil",
  NotebookEdit: "pencil",
  Read: "file",
  Grep: "search",
  Glob: "search",
  WebFetch: "globe",
  WebSearch: "globe",
  Task: "agent",
  Agent: "agent",
};
const oneLine = (t: string) => t.replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim();
/** Un percorso diventa il nome del file (nella card c'è poco spazio); un comando resta com'è. */
const brief = (summary: string) => (/^[^\s]*\/[^\s]+$/.test(summary) ? summary.split("/").pop()! : summary);

/** L'anteprima: gli ultimi passi come in un terminale in miniatura, il più recente in basso (nel DOM è il primo: board.css). */
function MiniLog({ s, preview }: { s?: Session; preview?: Preview }) {
  if (!preview) return <span className="bd-log loading">Leggo cosa sta facendo…</span>;
  if ("error" in preview) return <span className="bd-log empty">Anteprima non disponibile · {preview.error}</span>;
  const rows = preview.items.filter((i) => i.kind === "tool" || ((i.kind === "assistant" || i.kind === "user") && oneLine(i.text))).slice(-previewLines()).reverse();
  const ask = preview.pending?.kind === "approval" ? `Chiede il permesso: ${preview.pending.tool} ${preview.pending.detail}`.trim() : preview.pending ? `Ti chiede: ${askedBy(preview.pending)}` : s?.needsYou && s.note ? s.note : null;
  return (
    <span className="bd-log">
      {ask && <span className="bd-log-ask">{ask}</span>}
      {rows.map((i) =>
        i.kind === "tool" ? (
          <span key={i.id} className={`bd-log-row tool${i.isError ? " err" : ""}${!i.done ? " run" : ""}`}>
            <Icon name={TOOL_ICON[i.name] ?? "spark"} size={12} />
            <b>{i.name}</b>
            <span>{brief(i.summary)}</span>
            {!i.done && <i className="bd-spin" aria-label="in corso" />}
          </span>
        ) : i.kind === "assistant" ? (
          <span key={i.id} className="bd-log-row said">
            {oneLine(i.text)}
          </span>
        ) : i.kind === "user" ? (
          <span key={i.id} className="bd-log-row you">
            <b>{i.fromAgent ? "Agente:" : "Tu:"}</b> {oneLine(i.text)}
          </span>
        ) : null,
      )}
      {!rows.length && !ask && <span className="bd-log-row muted">Ancora niente in questa sessione</span>}
    </span>
  );
}

/** L'icona dell'agente con l'anello del colore del suo stato (pulsa se sta lavorando). */
export function AgentMark({ s, size }: { s: Session; size: number }) {
  const st = stateOf(s);
  const a = s.agent.toLowerCase();
  return (
    <span className={`bd-mark ${agentTone(a)} st-${st.key}`} style={{ width: size, height: size }} title={`${agentName(s.agent)} · ${st.label}`}>
      <AgentGlyph agent={a} size={size} />
    </span>
  );
}
