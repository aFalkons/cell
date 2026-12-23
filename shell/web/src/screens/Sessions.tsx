// La home: le sessioni del Mac in card, una per progetto, due per riga sul telefono. Ogni card mostra le chat più
// urgenti (chi ti aspetta, chi lavora): un tocco sulla chat la apre. Toccando la testata la card si allarga a tutta
// la riga con tutte le sue chat, i worker, i file fissati, lo stato Git e le azioni; un'altra card aperta si chiude.
// Ogni card ha la sua misura, quante colonne e quanto alta, che scegli trascinando la maniglia nell'angolo, e il
// suo posto: "Sistema le card" (o tieni premuto e trascina) e la metti dove vuoi. Misure e ordine restano.
// In alto, sotto la ricerca, i bottoncini per tutto il resto (agenda, server accesi, trova, app…).
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import type { View } from "../App";
import { AgentGlyph, MAKER, agentTone, useAgentTypes } from "../agents";
import { copyText } from "../chat/copy";
import { NewCoordinatorSheet } from "../chat/Workers";
import { ago, hub, sitesOf, useInventory, useProjectsSummary, type Indicator, type Inventory, type PreviousSession, type Project, type ProjectSummary, type Session } from "../hub";
import { Icon, type IconName } from "../icons";
import { cell, onPhone } from "../bridge";
import { ActionSheet, ConfirmSheet, PromptSheet, Sheet, Skeleton, useBackLayer, useLongPress, useRunner, useToast, type Action } from "../ui";
import { applyOrder, useArrange, type Dir } from "../board/arrange";
import { AddProjectSheet } from "./AddProject";
import { usePins } from "../pins";
import { PinnedFiles } from "./PinnedFiles";
import { subagentBadge } from "../chat/subagentText";

const AGENT: Record<string, string> = { claude: "Claude", codex: "Codex" };
const RANK: Record<NonNullable<Indicator>, number> = { approval: 0, failed: 1, question: 2, attention: 3, working: 4, background: 5 };
type Filter = "all" | "needs" | "working";

const load = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const save = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {}
};

/** Il pallino più urgente di un gruppo di sessioni (come countTileStatus dell'app). */
export function worst(list: Session[]): Indicator {
  let best: Indicator = null;
  for (const s of list) if (s.indicator && (best === null || RANK[s.indicator] < RANK[best])) best = s.indicator;
  return best;
}

/** /Users/<nome>/code/x → ~/code/x */
export const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");

// ------------------------------------------------------------------ sessione

/** Stato di un worker come lo scrive Ghostex (`coordinator status`), in italiano. */
const THREAD_STATE: Record<string, string> = {
  working: "al lavoro",
  blocked: "bloccato",
  waiting: "ti aspetta",
  finished: "finito",
  done: "fatto",
  sleeping: "dorme",
  closed: "chiuso",
  idle: "fermo",
  stopped: "fermato",
  resolved: "chiuso",
};

/** Cosa mostra la riga a destra: lo stato quando serve te o sta lavorando, altrimenti da quanto è ferma. */
const STATE: Partial<Record<NonNullable<Indicator>, string>> = { approval: "Permesso", question: "Domanda", failed: "Errore", attention: "Finito" };

export function Row({ s, open, menu, nested }: { s: Session; open: () => void; menu: () => void; nested?: boolean }) {
  const press = useLongPress(menu, open);
  const who = s.kind === "terminal" || !s.agent ? "Terminale" : (AGENT[s.agent] ?? s.agent);
  const state = s.indicator ? (s.problem ?? STATE[s.indicator]) : undefined;
  return (
    <button className={`row ind-${s.indicator ?? "none"}${s.isSleeping || s.isParked ? " dim" : ""}${nested ? " nested" : ""}`} {...press}>
      <span className="dot" />
      <span className="row-body">
        <span className="row-title">
          {s.role === "coordinator" && <Icon name="crown" size={13} className="crown" />}
          {s.isPinned && <Icon name="pin" size={12} className="pin" />}
          {s.title || "Sessione senza titolo"}
        </span>
        <span className="row-meta">
          {s.role === "coordinator" ? `${who} · coordinatore` : who}
          {s.role === "thread" && s.threadState && ` · ${THREAD_STATE[s.threadState] ?? s.threadState}`}
          {s.note && <> · <em>{s.note}</em></>}
          {s.isSleeping && " · dorme"}
          {s.isParked && " · parcheggiata"}
          {s.queued > 0 && ` · ${s.queued} in coda`}
          {s.sendFailed && " · invio fallito"}
          {s.subagents?.running ? <span className="row-subs"> · ◆ {subagentBadge(s.subagents)}</span> : null}
        </span>
      </span>
      {state ? (
        <span className="row-state">{state}</span>
      ) : s.indicator === "working" ? (
        <span className="row-time working">{ago(s.workingSince || s.lastAt)}</span>
      ) : (
        <span className="row-time">{ago(s.lastAt)}</span>
      )}
    </button>
  );
}

/**
 * Menu di una sessione. Dalla lista (open): Apri in cima. Da dentro la sessione (go): le scorciatoie al suo
 * progetto, e dopo "Chiudi sessione" si torna indietro (onKilled).
 */
/**
 * Le sessioni di un progetto, con i worker (thread) sotto il loro coordinatore. I worker sono piegati
 * per default, come nell'app ufficiale; quelli che aspettano te restano visibili anche da piegati.
 * Un worker il cui coordinatore non è nella lista (filtri, ricerca) compare come una riga normale.
 */
export function SessionList({ sessions, open, menu }: { sessions: Session[]; open: (s: Session) => void; menu: (s: Session) => void }) {
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>(() => load("cell.threadsOpen", {}));
  const toggle = (id: string) => {
    const next = { ...unfolded, [id]: !unfolded[id] };
    setUnfolded(next);
    save("cell.threadsOpen", next);
  };
  const ids = new Set(sessions.map((s) => s.id));
  const isChild = (s: Session) => s.role === "thread" && !!s.coordinatorId && ids.has(s.coordinatorId);
  const children = new Map<string, Session[]>();
  for (const s of sessions) if (isChild(s)) children.set(s.coordinatorId!, [...(children.get(s.coordinatorId!) ?? []), s]);
  return (
    <>
      {sessions
        .filter((s) => !isChild(s))
        .map((s) => {
          const kids = children.get(s.id) ?? [];
          const expanded = !!unfolded[s.id];
          const shown = expanded ? kids : kids.filter((k) => k.needsYou || k.indicator === "failed");
          const working = kids.filter((k) => k.indicator === "working").length;
          return (
            <Fragment key={s.id}>
              <Row s={s} open={() => open(s)} menu={() => menu(s)} />
              {kids.length > 0 && (
                <button className={`threads-toggle ind-${worst(kids) ?? "none"}`} onClick={() => toggle(s.id)} aria-expanded={expanded}>
                  <Icon name="users" size={15} />
                  <span>
                    {kids.length} worker{working > 0 && ` · ${working} al lavoro`}
                  </span>
                  <span className="dot" />
                  <Icon name={expanded ? "down" : "right"} size={15} />
                </button>
              )}
              {shown.map((k) => (
                <Row key={k.id} s={k} nested open={() => open(k)} menu={() => menu(k)} />
              ))}
            </Fragment>
          );
        })}
    </>
  );
}

export function SessionMenu({ s, close, open, go, onKilled }: { s: Session; close: () => void; open?: () => void; go?: (v: View) => void; onKilled?: () => void }) {
  const run = useRunner();
  const [ask, setAsk] = useState<"rename" | "kill" | null>(null);
  const act = (action: string, body: unknown, ok: string) => run(() => hub.action(s.id, action, body), ok);

  if (ask === "rename")
    return <PromptSheet title="Rinomina sessione" initial={s.title} onClose={close} onSubmit={(title) => act("rename", { title }, "Rinominata")} />;
  if (ask === "kill")
    return (
      <ConfirmSheet
        title="Chiudere la sessione?"
        detail={`"${s.title}" si chiude sul Mac. Potrai riaprirla da Sessioni chiuse.`}
        confirm="Chiudi"
        danger
        onClose={close}
        onConfirm={() => act("kill", {}, "Sessione chiusa").then((ok) => ok && onKilled?.())}
      />
    );
  return (
    <ActionSheet
      title={s.title || "Sessione"}
      subtitle={s.note ?? undefined}
      onClose={close}
      tiles={
        go && [
          { label: "Progetto", icon: "folder", onPick: () => go({ name: "project", projectId: s.projectId }) },
          { label: "File", icon: "fileCode", onPick: () => go({ name: "files", projectId: s.projectId }) },
          { label: "Git", icon: "branch", onPick: () => go({ name: "changes", projectId: s.projectId }) },
        ]
      }
      actions={[
        { label: "Apri", icon: "open", onPick: () => open?.(), hidden: !open },
        { label: "Rinomina", icon: "pencil", onPick: () => setAsk("rename"), keepOpen: true },
        { label: "Segna come vista", icon: "check", onPick: () => act("seen", {}, "Segnata come vista"), hidden: !s.needsYou && !s.done },
        "-",
        { label: s.isSleeping ? "Sveglia" : "Metti a dormire", icon: s.isSleeping ? "sun" : "moon", onPick: () => act(s.isSleeping ? "wake" : "sleep", {}, s.isSleeping ? "Svegliata" : "Dorme") },
        { label: s.isPinned ? "Togli dalle fissate" : "Fissa in alto", icon: "pin", onPick: () => act("pin", { pinned: !s.isPinned }, s.isPinned ? "Tolta" : "Fissata") },
        { label: s.isParked ? "Riprendi dal parcheggio" : "Parcheggia", icon: "park", onPick: () => act("park", { parked: !s.isParked }, s.isParked ? "Ripresa" : "Parcheggiata") },
        "-",
        { label: "Chiudi sessione", icon: "stop", danger: true, onPick: () => setAsk("kill"), keepOpen: true },
      ]}
    />
  );
}

// ------------------------------------------------------------------ nuova sessione, sessioni chiuse

/**
 * Scelta dell'agente. projectId: il progetto da cui si arriva (testata o pagina del progetto), già selezionato.
 * onCreated: la sessione appena nata, per chi la vuole mostrare (la Plancia).
 */
export function NewSession({
  inv,
  projectId: from,
  close,
  addProject,
  onCreated,
}: {
  inv: Inventory;
  projectId?: string;
  close: () => void;
  addProject?: () => void;
  onCreated?: (projectId: string, sessionId: string | null) => void;
}) {
  const run = useRunner();
  const toast = useToast();
  const [projectId, setProjectId] = useState<string>(() => from ?? load("cell.lastProject", (inv.projects.find((p) => !p.builtIn) ?? inv.projects[0])?.id ?? ""));
  const [busy, setBusy] = useState(false);
  const [coordinator, setCoordinator] = useState(false);
  const pick = (id: string) => {
    setProjectId(id);
    save("cell.lastProject", id);
  };
  const create = async (work: () => Promise<{ sessionId?: string | null }>, ok: string) => {
    setBusy(true);
    save("cell.lastProject", projectId);
    let sessionId: string | null = null;
    if (await run(async () => (sessionId = (await work()).sessionId ?? null), ok)) {
      close();
      onCreated?.(projectId, sessionId);
    }
    setBusy(false);
  };
  const { ready, missing } = useAgentTypes(inv.agents);
  const project = inv.projects.find((p) => p.id === projectId);
  // Coordinatore: il foglio fa tutto (agente, modello, obiettivo, primo compito) e apre la sessione
  if (coordinator) return <NewCoordinatorSheet projectId={projectId} close={close} onCreated={onCreated} />;
  return (
    <Sheet title={from && project ? `Nuova sessione · ${project.name}` : "Nuova sessione"} onClose={close}>
      {!from && (
        <>
          <div className="sheet-label">Progetto</div>
          <div className="chips wrap">
            {inv.projects.map((p) => (
              <button key={p.id} className={`chip${p.id === projectId ? " on" : ""}`} onClick={() => pick(p.id)}>
                {p.name}
              </button>
            ))}
          </div>
        </>
      )}
      <div className="sheet-label">Avvia</div>
      <div className="agent-grid">
        {ready.map((a) => (
          <button key={a.id} disabled={busy || !projectId} onClick={() => create(() => hub.createAgent(projectId, a.id), `${a.name} avviato`)}>
            <span className={`bd-mark agent-face ${agentTone(a.id)}`}>
              <AgentGlyph agent={a.id} name={a.name} size={30} />
            </span>
            <span className="agent-who">
              {a.name}
              {MAKER[a.id] && <small>{MAKER[a.id]}</small>}
            </span>
          </button>
        ))}
        <button disabled={busy || !projectId} onClick={() => create(() => hub.createTerminal(projectId), "Terminale aperto")}>
          <span className="agent-face">
            <Icon name="terminal" size={18} />
          </span>
          Terminale
        </button>
        <button disabled={busy || !projectId} onClick={() => setCoordinator(true)}>
          <span className="agent-face">
            <Icon name="crown" size={18} />
          </span>
          Coordinatore
        </button>
      </div>
      {missing.length > 0 && (
        <>
          <div className="sheet-label">Da installare sul Mac</div>
          <div className="chips wrap">
            {missing.map((a) => (
              <button key={a.id} className="chip agent-missing" onClick={() => toast(`${a.name} non è installato sul Mac: installalo e qui si potrà avviare`)}>
                {a.name}
                {MAKER[a.id] && <small>{MAKER[a.id]}</small>}
              </button>
            ))}
          </div>
        </>
      )}
      {addProject && (
        <div className="sheet-actions">
          <button onClick={addProject}>
            <Icon name="folderPlus" />
            <span className="action-text">Aggiungi un progetto…</span>
          </button>
        </div>
      )}
    </Sheet>
  );
}

function PreviousSessions({ close }: { close: () => void }) {
  const run = useRunner();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PreviousSession[] | null>(null);
  const [restore, setRestore] = useState<PreviousSession | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      hub.previous(query).then((r) => setResults(r.results ?? []), () => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  if (restore)
    return (
      <ConfirmSheet
        title="Riaprire la sessione?"
        detail={`"${restore.displayTitle || restore.title}" torna come nuova sessione; l'agente riprende quando la apri.`}
        confirm="Riapri"
        onClose={close}
        onConfirm={() => run(() => hub.restore(restore.projectId, restore.sessionId), "Sessione riaperta")}
      />
    );
  return (
    <Sheet title="Sessioni chiuse" onClose={close}>
      <input className="field" placeholder="Cerca" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="sheet-list">
        {results === null && <Skeleton rows={4} />}
        {results?.length === 0 && <p className="empty">Nessuna sessione chiusa.</p>}
        {results?.map((r) => (
          <button key={`${r.projectId}:${r.sessionId}`} className="row" onClick={() => setRestore(r)}>
            <span className="row-body">
              <span className="row-title">{r.displayTitle || r.title || "Sessione"}</span>
              <span className="row-meta">
                {r.projectTitle} · {r.agentName ?? "terminale"}
              </span>
            </span>
            <span className="row-time">{ago(r.closedAt)}</span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ progetto

/** Sessioni ferme: niente lavoro in corso, niente da guardare, non fissate. Sono quelle che "Addormenta/Chiudi le inattive" toccano. */
export const idleSessions = (list: Session[]) => list.filter((s) => !s.indicator && !s.needsYou && !s.done && !s.isPinned);

/** "main · 4 modifiche · ↑2 · :5173" sotto il nome del progetto. */
export function ProjectStatus({ summary }: { summary?: ProjectSummary }) {
  const sites = sitesOf(summary);
  if (!summary || (!summary.isRepo && !sites.length)) return null;
  return (
    <span className="project-sub">
      {summary.isRepo && (
        <span className={summary.dirty ? "dirty" : ""}>
          <Icon name="branch" size={13} />
          {summary.branch ?? "HEAD staccata"}
          {summary.dirty ? ` · ${summary.dirty} ${summary.dirty === 1 ? "modifica" : "modifiche"}` : " · pulito"}
          {summary.ahead > 0 && ` · ↑${summary.ahead}`}
          {summary.behind > 0 && ` · ↓${summary.behind}`}
        </span>
      )}
      {sites.length > 0 && (
        <span className="ports">
          <Icon name="globe" size={13} />
          {sites.map((p) => `:${p}`).join(" ")}
        </span>
      )}
    </span>
  );
}

/** Menu del progetto (pressione lunga sulla testata, ⋯ nella pagina del progetto). */
export function ProjectMenu({
  project,
  sessions,
  summary,
  go,
  close,
  onNew,
  fromPage,
  size,
  onSize,
  onArrange,
}: {
  project: Project;
  sessions: Session[];
  summary?: ProjectSummary;
  go: (v: View) => void;
  close: () => void;
  onNew: () => void;
  fromPage?: boolean;
  /** dalla home: la misura della card del progetto e come cambiarla, e "Sistema le card" */
  size?: CardSize;
  onSize?: (size: CardSize) => void;
  onArrange?: () => void;
}) {
  const run = useRunner();
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const idle = idleSessions(sessions);
  const awake = idle.filter((s) => !s.isSleeping);
  const terminal = () => run(() => hub.createTerminal(project.id), "Terminale aperto");
  const bulk = (list: Session[], action: string, ok: string) =>
    run(async () => {
      for (const s of list) await hub.action(s.id, action, {});
    }, ok);
  const files = () => go({ name: "files", projectId: project.id });
  const changes = () => go({ name: "changes", projectId: project.id });

  if (ask)
    return (
      <ConfirmSheet
        title="Chiudere le sessioni inattive?"
        detail={`Si chiudono sul Mac ${idle.length === 1 ? "1 sessione ferma" : `${idle.length} sessioni ferme`} di ${project.name}. Restano quelle al lavoro, da guardare o fissate. Le ritrovi in Sessioni chiuse.`}
        confirm="Chiudi"
        danger
        onClose={close}
        onConfirm={() => bulk(idle, "kill", idle.length === 1 ? "1 sessione chiusa" : `${idle.length} sessioni chiuse`)}
      />
    );
  const tiles: Action[] = [
    { label: "Nuova", icon: "plus", keepOpen: true, onPick: onNew },
    { label: "Terminale", icon: "terminal", onPick: terminal },
    { label: "File", icon: "folder", onPick: files },
    { label: "Git", icon: "branch", onPick: changes, hidden: summary && !summary.isRepo },
  ];
  return (
    <ActionSheet
      title={project.name}
      subtitle={shortPath(project.path)}
      tiles={tiles}
      onClose={close}
      actions={[
        { label: "Apri il progetto", icon: "open", hint: "sessioni, file, Git e server in una pagina", hidden: fromPage, onPick: () => go({ name: "project", projectId: project.id }) },
        {
          label: "Server",
          icon: "globe",
          hint: sitesOf(summary).length ? sitesOf(summary).map((p) => `:${p}`).join(" ") : "nessun sito acceso in questo progetto",
          onPick: () => go({ name: "ports", projectId: project.id }),
        },
        { label: "Prompt del progetto", icon: "search", hint: "tutto quello che hai chiesto agli agenti qui", onPick: () => go({ name: "find", project: project.path }) },
        { label: "Copia percorso", icon: "copy", onPick: () => copyText(project.path) && toast("Percorso copiato") },
        ...(onSize
          ? ([
              "-",
              ...PRESETS.map((p) => ({ label: `Card ${p.label}`, icon: size && sameSize(size, p.size) ? "check" : "grid", hint: p.hint, onPick: () => onSize(p.size) }) as Action),
              ...(onArrange ? [{ label: "Sistema le card", icon: "move", hint: "spostale dove vuoi e cambia le misure", onPick: onArrange } as Action] : []),
            ] as (Action | "-")[])
          : []),
        "-",
        {
          label: "Metti a dormire le inattive",
          icon: "moon",
          disabled: !awake.length,
          hint: awake.length ? `${awake.length} ${awake.length === 1 ? "sessione ferma" : "sessioni ferme"}` : "nessuna sessione ferma sveglia",
          onPick: () => bulk(awake, "sleep", awake.length === 1 ? "1 sessione dorme" : `${awake.length} sessioni dormono`),
        },
        {
          label: "Chiudi le inattive",
          icon: "stop",
          danger: true,
          disabled: !idle.length,
          hint: idle.length ? undefined : "nessuna sessione ferma",
          keepOpen: true,
          onPick: () => setAsk(true),
        },
      ]}
    />
  );
}

/** Prima chi ti aspetta o si è bloccato, poi chi lavora, poi chi ha finito, poi gli altri (a parità, l'ordine di Ghostex). */
const urgency = (s: Session) => (s.needsYou || s.indicator === "failed" ? 0 : s.indicator === "working" || s.indicator === "background" ? 1 : s.done ? 2 : 3);
/** quante chat si vedono nella card chiusa (con una in più si mostrano tutte, invece di "+1 altra") */
const PREVIEW = 3;

/** Una chat nella card del progetto: pallino dello stato, titolo, e sotto chi è e da quanto. Pressione lunga: il menu. */
function ChatLine({ s, open, menu, wide = false, cut = false }: { s: Session; open: () => void; menu: () => void; wide?: boolean; cut?: boolean }) {
  const press = useLongPress(menu, open);
  const who = s.kind === "terminal" || !s.agent ? "Terminale" : (AGENT[s.agent] ?? s.agent);
  const state = s.indicator ? (s.problem ?? STATE[s.indicator]) : undefined;
  const when = s.indicator === "working" ? ago(s.workingSince || s.lastAt) : ago(s.lastAt);
  const subs = s.subagents?.running ?? 0;
  return (
    <button
      className={`pchat ind-${s.indicator ?? "none"}${s.isSleeping || s.isParked ? " dim" : ""}${cut ? " cut" : ""}`}
      {...press}
      aria-label={`${s.title || "Sessione senza titolo"}, ${state ?? who}`}
      aria-hidden={cut || undefined}
      tabIndex={cut ? -1 : undefined}
    >
      <span className="dot" />
      <span className="pchat-body">
        <span className="pchat-title">
          {s.role === "coordinator" && <Icon name="crown" size={12} className="crown" />}
          <span>{s.title || "Sessione senza titolo"}</span>
        </span>
        <span className="pchat-meta">
          {state ? <b>{state}</b> : who}
          {when && !state && ` · ${when}`}
          {/* nelle card larghe c'è posto anche per cosa chiede o cosa sta facendo */}
          {wide && s.note && !s.done && <span className="pchat-note"> · {s.note}</span>}
          {subs > 0 && (
            <span className="pchat-subs" title={subagentBadge(s.subagents)}>
              ◆ {subs}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

/**
 * La card di un progetto. Chiusa: nome, quante chat e cosa succede, e le chat più urgenti da aprire con un tocco,
 * quante ne stanno nella sua misura (le altre in "+N altre"); larga, le chat dicono anche cosa fanno e vanno
 * affiancate; alta, anche Git e i server e i tasti. Aperta (open): prende tutta la riga, con tutte le chat (i worker
 * sotto il loro coordinatore), i file fissati, lo stato Git e i server, e i tasti per una sessione nuova e per la
 * pagina del progetto.
 */
function ProjectCard({
  project,
  sessions,
  pins,
  summary,
  open,
  size,
  cols,
  step,
  mode,
  onSize,
  onToggle,
  onSession,
  onSessionMenu,
  onMenu,
  onNew,
  onPage,
  onPick,
  go,
}: {
  project: Project;
  sessions: Session[];
  pins: ReturnType<typeof usePins>;
  summary?: ProjectSummary;
  open: boolean;
  size: CardSize;
  /** quante colonne ha la griglia adesso: la card non ne prende di più */
  cols: number;
  /** quanto vale una colonna e una riga della griglia, in px (per la maniglia) */
  step: () => GridStep;
  /** dentro "Sistema le card": arranging, scelta per le frecce (selected), presa col dito (picked) */
  mode?: "arranging" | "selected" | "picked";
  /** live: durante il trascinamento della maniglia (niente animazione) */
  onSize: (size: CardSize, live?: boolean) => void;
  onToggle: () => void;
  onSession: (s: Session) => void;
  onSessionMenu: (s: Session) => void;
  onMenu: () => void;
  onNew: () => void;
  onPage: () => void;
  /** un tocco dentro "Sistema le card": la card si sceglie per le frecce */
  onPick: () => void;
  go: (v: View) => void;
}) {
  const press = useLongPress(onMenu, onToggle);
  const ref = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLButtonElement>(null);
  const chatsRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  // aperta, la card si porta in vista (se era in fondo allo schermo)
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open]);
  const ids = new Set(sessions.map((s) => s.id));
  // i worker stanno sotto il coordinatore: nella card chiusa si vedono solo se ti aspettano
  const top = sessions.filter((s) => !(s.role === "thread" && s.coordinatorId && ids.has(s.coordinatorId)) || s.needsYou);
  const ranked = top.map((s, i) => [s, i] as const).sort((a, b) => urgency(a[0]) - urgency(b[0]) || a[1] - b[1]).map(([s]) => s);
  const span = Math.max(1, Math.min(size.w, cols));
  // senza un'altezza scelta da te la card è alta quanto testata, chat più urgenti (fino a PREVIEW) e piede: si
  // misura (dipende da testo, densità, colonne), prima di mostrarla
  const [autoH, setAutoH] = useState(() => 4 + 2 * Math.max(1, Math.min(ranked.length, PREVIEW)));
  const h = size.h ?? autoH;
  const wide = span > 1;
  useLayoutEffect(() => {
    if (open || size.h != null) return;
    const card = ref.current;
    const box = chatsRef.current;
    const g = card?.parentElement;
    if (!card || !box || !g || !headRef.current) return;
    const cs = getComputedStyle(g);
    const row = parseFloat(cs.getPropertyValue("--pc-row"));
    const gap = parseFloat(cs.rowGap) || 0;
    if (!row) return;
    const lines = (Array.from(box.children) as HTMLElement[]).filter((el) => el.classList.contains("pchat") || el.classList.contains("pcard-more"));
    const last = lines[Math.min(lines.length, PREVIEW) - 1];
    const chats = last ? last.offsetTop + last.offsetHeight + (parseFloat(getComputedStyle(box).paddingBottom) || 0) : 0;
    const need = headRef.current.offsetHeight + chats + (footRef.current?.offsetHeight ?? 0);
    const next = Math.max(MIN_H, Math.min(MAX_H, Math.ceil((need + gap) / (row + gap))));
    if (next !== autoH) setAutoH(next);
  });
  const list = ranked.slice(0, MAX_LINES);
  // quante chat ci stanno davvero (dipende da testo, densità, colonne): si misura, le altre vanno in "+N altre"
  const [fit, setFit] = useState(list.length);
  useLayoutEffect(() => {
    const box = chatsRef.current;
    if (!box) return;
    const measure = () => {
      let n = 0;
      for (const el of Array.from(box.children) as HTMLElement[]) {
        if (!el.classList.contains("pchat")) continue;
        if (el.offsetTop + el.offsetHeight > box.clientHeight + 1) break;
        n++;
      }
      setFit(n);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [open, list.length, span, h]);
  const shown = Math.min(fit, list.length);
  const hidden = sessions.length - shown;
  const needs = sessions.filter((s) => s.needsYou).length;
  const working = sessions.filter((s) => s.indicator === "working").length;
  const subs = sessions.reduce((n, s) => n + (s.subagents?.running ?? 0), 0);
  const line = [needs ? `${needs} ti ${needs === 1 ? "aspetta" : "aspettano"}` : "", working ? `${working} al lavoro` : "", subs ? `◆ ${subs}` : ""].filter(Boolean).join(" · ") || (sessions.length ? "tutte ferme" : pins.length ? "solo file fissati" : "");
  return (
    <section
      ref={ref}
      data-pid={project.id}
      className={`pcard ind-${worst(sessions) ?? "none"}${wide ? " wide" : ""}${open ? " open" : ""}${mode ? ` ${mode}` : ""}`}
      style={{ "--vtn": `pcard-${project.id}`, "--w": span, "--h": h } as CSSProperties}
      onClick={mode ? onPick : undefined}
    >
      <button ref={headRef} className="pcard-head" {...press} aria-expanded={open} aria-label={`${project.name}: ${open ? "riduci" : "mostra tutte le chat"}`}>
        <span className="pcard-title">
          <span className="dot" />
          <span className="pcard-name">{project.name}</span>
          <span className="project-count">{sessions.length}</span>
          <Icon name={open ? "down" : "right"} size={16} className="pcard-chev" />
        </span>
        {!open && line && <span className="pcard-line">{line}</span>}
        {(open || h >= RICH_H) && <ProjectStatus summary={summary} />}
      </button>
      {open ? (
        <div className="pcard-all">
          <SessionList sessions={sessions} open={onSession} menu={onSessionMenu} />
          <PinnedFiles list={pins} go={go} />
          <div className="pcard-actions">
            <button onClick={onNew}>
              <Icon name="plus" size={18} />
              Nuova
            </button>
            <button onClick={onPage}>
              <Icon name="folder" size={18} />
              Progetto
            </button>
            <button onClick={onMenu} aria-label={`Altre azioni di ${project.name}`}>
              <Icon name="more" size={18} />
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="pcard-chats" ref={chatsRef}>
            {list.map((x, i) => (
              <ChatLine key={x.id} s={x} wide={wide} cut={i >= fit} open={() => onSession(x)} menu={() => onSessionMenu(x)} />
            ))}
            {!sessions.length && pins.length > 0 && (
              <button className="pcard-more" onClick={onToggle}>
                <Icon name="pin" size={13} /> {pins.length === 1 ? "1 file fissato" : `${pins.length} file fissati`}
              </button>
            )}
          </div>
          {h >= ACTIONS_H && (
            <div className="pcard-actions pcard-actions-in">
              <button onClick={onNew}>
                <Icon name="plus" size={18} />
                Nuova
              </button>
              <button onClick={onPage}>
                <Icon name="folder" size={18} />
                Progetto
              </button>
            </div>
          )}
          <div className="pcard-foot" ref={footRef}>
            {hidden > 0 && (
              <button className="pcard-more" onClick={onToggle}>
                {hidden === 1 ? "+1 altra" : `+${hidden} altre`}
              </button>
            )}
          </div>
          <SizeGrip name={project.name} size={size} span={span} h={h} cols={cols} step={step} onSize={onSize} />
        </>
      )}
    </section>
  );
}

/**
 * La misura di una card della home: quante colonne (w) e quante righe (h) della griglia. Le righe sono basse
 * (--pc-row in home.css: con lo spazio fra le card, un passo di 30 px), così l'altezza si sceglie quasi a piacere.
 * Senza h la card è alta quanto le sue chat più urgenti (fino a tre). Le colonne sono quelle che ci stanno (2 sul
 * telefono, 3 sull'iPad in verticale, 5 in orizzontale): w più grande prende tutta la riga.
 */
export type CardSize = { w: number; h?: number };
/** quanto vale una colonna e una riga della griglia, in px (gap compreso) */
type GridStep = { col: number; row: number };
/** la più bassa: testata e piede; la più alta: quasi due schermi del telefono */
const MIN_H = 4;
const MAX_H = 30;
/** da quest'altezza (circa 300 px) la card mostra anche Git e i server, e da 13 (circa 380) i tasti Nuova e Progetto */
const RICH_H = 11;
const ACTIONS_H = 13;
/** le chat che una card prova a mostrare (quelle che non ci stanno si contano in "+N altre") */
const MAX_LINES = 40;
const PRESETS: { label: string; hint: string; size: CardSize }[] = [
  { label: "piccola", hint: "una colonna, le chat più urgenti", size: { w: 1 } },
  { label: "larga", hint: "due colonne, con cosa fanno", size: { w: 2 } },
  { label: "grande", hint: "due colonne e alta, con Git e i tasti", size: { w: 2, h: 16 } },
  { label: "su tutta la riga", hint: "tutte le colonne, le chat affiancate", size: { w: 99, h: 12 } },
];
const SMALL: CardSize = { w: 1 };
const sameSize = (a: CardSize, b: CardSize) => a.w === b.w && a.h === b.h;
/** le misure salvate; quelle di prima (piccola, larga, grande) diventano colonne e righe */
function loadSizes(): Record<string, CardSize> {
  const old: Record<string, CardSize> = { s: PRESETS[0].size, w: PRESETS[1].size, l: PRESETS[2].size };
  const raw = load<Record<string, CardSize | string>>("cell.cardSize", {});
  const out: Record<string, CardSize> = {};
  for (const [id, v] of Object.entries(raw)) {
    const size = typeof v === "string" ? old[v] : v;
    if (size && Number.isFinite(size.w)) out[id] = size;
  }
  return out;
}

/**
 * La maniglia nell'angolo della card. Trascinandola la card cresce o si stringe di una colonna alla volta (verso
 * destra o sinistra) e di 30 px alla volta (in basso o in alto), e si vede subito come viene; un tocco passa alla
 * misura dopo (piccola → larga → grande → piccola).
 */
function SizeGrip({ name, size, span, h, cols, step, onSize }: { name: string; size: CardSize; span: number; h: number; cols: number; step: () => GridStep; onSize: (size: CardSize, live?: boolean) => void }) {
  const drag = useRef<{ x: number; y: number; w: number; h: number; auto: boolean; step: GridStep; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const [tip, setTip] = useState<string | null>(null);
  const down = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, w: span, h, auto: size.h == null, step: step(), moved: false };
    dragged.current = false;
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 10) return;
    d.moved = true;
    dragged.current = true;
    const w = Math.max(1, Math.min(cols, d.w + Math.round(dx / d.step.col)));
    const dh = Math.round(dy / d.step.row);
    const nh = Math.max(MIN_H, Math.min(MAX_H, d.h + dh));
    setTip(`${w} × ${nh}`);
    // solo più larga o più stretta: l'altezza resta quella che si adatta alle chat
    const next: CardSize = d.auto && !dh ? { w } : { w, h: nh };
    if (!sameSize(next, { w: Math.min(size.w, cols), h: size.h })) onSize(next, true);
  };
  const up = () => {
    drag.current = null;
    setTip(null);
  };
  const at = PRESETS.slice(0, 3).findIndex((p) => sameSize(p.size, size));
  return (
    <>
      {tip && (
        <span className="pcard-tip" aria-hidden>
          {tip}
        </span>
      )}
      <button
        className="pcard-grip"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onClick={(e) => {
          e.stopPropagation();
          if (dragged.current) return void (dragged.current = false);
          onSize(PRESETS[(at + 1) % 3].size);
        }}
        aria-label={`${name}: card di ${span === 1 ? "una colonna" : `${span} colonne`}, alta ${h}. Trascina per cambiare misura, tocca per la prossima`}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
          <path d="M14 6v8H6M14 14 9 9M10 2H2v8M2 2l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </>
  );
}

/**
 * Un cambio delle card (aperta, misura) con le transizioni della pagina, dove ci sono: la card cresce al suo posto
 * e le altre scivolano. Le card hanno un nome di transizione solo adesso (home.css, data-vt): nel cambio di
 * schermata la pagina scorre tutta insieme; e niente slittamento di lato (data-nav è del cambio di schermata).
 */
function cardTransition(update: () => void) {
  const apply = () => flushSync(update);
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  const root = document.documentElement;
  if (!doc.startViewTransition || root.dataset.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches) return apply();
  delete root.dataset.nav;
  root.dataset.vt = "cards";
  doc.startViewTransition(apply).finished.catch(() => {}).finally(() => delete root.dataset.vt);
}

/** La card aperta resta aperta tornando da una chat, ma solo finché l'app è aperta: riaprendola sono tutte chiuse. */
let openCard: string | null = null;

/** l'ordine delle card scelto in "Sistema le card" (su questo dispositivo) */
const ORDER_KEY = "cell.cardOrder";
const STEP_LABEL: Record<Dir, string> = { left: "Sposta a sinistra", right: "Sposta a destra", up: "Sposta su", down: "Sposta giù" };
/** il nuovo ordine delle card visibili, dentro quello di tutti: i posti dei visibili si riempiono nel nuovo ordine */
function mergeOrder(full: string[], visible: string[]): string[] {
  const shown = new Set(visible);
  let k = 0;
  return full.map((id) => (shown.has(id) ? visible[k++] : id));
}

// ------------------------------------------------------------------ home

/** Il telefono ha il root (Magisk installato): si guarda una volta, l'elenco delle app non è gratis. */
let magisk: boolean | null = null;
const rooted = () => (magisk ??= cell.apps().some((a) => a.pkg === "com.topjohnwu.magisk"));

export function Sessions({ go }: { go: (v: View) => void }) {
  const { inv, error } = useInventory();
  const summary = useProjectsSummary();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [expanded, setExpandedState] = useState<string | null>(() => openCard);
  const [menu, setMenu] = useState<Session | null>(null);
  const [sheet, setSheet] = useState<"new" | "previous" | "addProject" | null>(null);
  const [newIn, setNewIn] = useState<string | undefined>(undefined);
  const [projectMenu, setProjectMenu] = useState<Project | null>(null);
  const pinned = usePins();
  const toast = useToast();

  // la misura di ogni card, scelta da te (maniglia nell'angolo o menu del progetto): resta anche riaprendo l'app
  const [sizes, setSizes] = useState<Record<string, CardSize>>(loadSizes);
  const sizeOf = (id: string) => sizes[id] ?? SMALL;
  const setSize = (id: string, size: CardSize, live = false) => {
    if (sameSize(sizeOf(id), size)) return;
    const next = { ...sizes, [id]: size };
    save("cell.cardSize", next);
    // trascinando la maniglia la griglia si riassesta subito; con un tocco o dal menu la card cresce animata
    if (live) setSizes(next);
    else cardTransition(() => setSizes(next));
  };
  // una card aperta alla volta; con le transizioni della pagina (dove ci sono) la card cresce invece di saltare
  const toggle = (id: string) => {
    const next = expanded === id ? null : id;
    openCard = next;
    cardTransition(() => setExpandedState(next));
  };
  const open = (s: Session) => go({ name: "session", id: s.id });
  const newSession = (projectId?: string) => {
    setNewIn(projectId);
    setProjectMenu(null);
    setSheet("new");
  };

  // l'ordine delle card scelto da te ("Sistema le card"); senza, prima chi ti aspetta
  const [order, setOrder] = useState<string[] | null>(() => load<string[] | null>(ORDER_KEY, null));

  const { groups, others, fullIds } = useMemo(() => {
    if (!inv) return { groups: [], others: [], fullIds: [] as string[] };
    const q = query.trim().toLowerCase();
    const shown = inv.sessions.filter(
      (s) =>
        (filter === "all" || (filter === "needs" ? s.needsYou || s.done : s.indicator === "working")) &&
        (!q || s.title.toLowerCase().includes(q)),
    );
    // i file fissati (pins.ts) stanno sotto il loro progetto; la ricerca li filtra per nome, i filtri di stato li nascondono
    const pinsOf = (id: string) => (filter === "all" ? pinned.filter((p) => p.projectId === id && (!q || p.path.toLowerCase().includes(q))) : []);
    const all = inv.projects.map((p) => ({ project: p, sessions: shown.filter((s) => s.projectId === p.id), pins: pinsOf(p.id) }));
    // Senza filtri restano raggiungibili anche i progetti senza sessioni aperte (in fondo, compatti)
    const plain = filter === "all" && !q;
    // in cima i progetti con qualcuno che ti aspetta; per il resto l'ordine di Ghostex (chi inizia o smette di
    // lavorare non sposta le card: si ritrovano dove le avevi lasciate)
    // lavorare non sposta le card: si ritrovano dove le avevi lasciate). Con un ordine tuo, quello e basta.
    const rank = (g: (typeof all)[number]) => (g.sessions.some((x) => x.needsYou || x.indicator === "failed") ? 0 : 1);
    const full = applyOrder(
      all
        .map((g, i) => [g, i] as const)
        .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
        .map(([g]) => g),
      (g) => g.project.id,
      order,
    );
    return {
      groups: full.filter((g) => g.sessions.length > 0 || g.pins.length > 0),
      others: plain ? all.filter((g) => g.sessions.length === 0 && !g.pins.length && !inv.sessions.some((s) => s.projectId === g.project.id)).map((g) => g.project) : [],
      // tutti i progetti, anche quelli nascosti da filtri e ricerca: spostando le card visibili gli altri restano al loro posto
      fullIds: full.map((g) => g.project.id),
    };
  }, [inv, filter, query, pinned, order]);

  // "Sistema le card": trascinale dove vuoi (anche tenendo premuto: il menu si chiude e la card si stacca)
  const arr = useArrange(
    groups.map((g) => g.project.id),
    (ids) => {
      const merged = mergeOrder(fullIds, ids);
      setOrder(merged);
      save(ORDER_KEY, merged);
    },
    {
      hold: "menu",
      axis: "y",
      onLift: () => {
        setMenu(null);
        setProjectMenu(null);
      },
    },
  );
  useBackLayer(() => arr.setArranging(false), arr.arranging);
  const arrange = (select?: string) => {
    setQuery("");
    setFilter("all");
    openCard = null;
    setExpandedState(null);
    arr.setArranging(true);
    if (select) arr.setSelected(select);
  };
  const byId = new Map(groups.map((g) => [g.project.id, g]));
  const selected = arr.selected ? byId.get(arr.selected) : undefined;

  // le colonne della griglia (quante ne stanno: CSS auto-fill) e quanto vale un passo, per la maniglia delle card
  const grid = useRef<HTMLDivElement | null>(null);
  const [cols, setCols] = useState(2);
  const setGridRef = arr.rowProps.ref;
  const setGrid = useCallback(
    (el: HTMLDivElement | null) => {
      grid.current = el;
      setGridRef(el);
    },
    [setGridRef],
  );
  const metrics = () => {
    const g = grid.current;
    const cs = g ? getComputedStyle(g) : null;
    const px = (v: string | undefined) => parseFloat(v ?? "") || 0;
    const gap = px(cs?.columnGap);
    const min = px(cs?.getPropertyValue("--pc-min"));
    const width = g?.clientWidth ?? 0;
    // come auto-fill: quante colonne larghe almeno --pc-min ci stanno
    const n = min > 0 ? Math.max(1, Math.floor((width + gap) / (Math.min(min, width) + gap))) : 2;
    return { n, col: (width - (n - 1) * gap) / n + gap, row: px(cs?.getPropertyValue("--pc-row")) + px(cs?.rowGap) };
  };
  const hasGrid = groups.length > 0;
  useLayoutEffect(() => {
    const g = grid.current;
    if (!g) return;
    const read = () => setCols(metrics().n);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(g);
    return () => ro.disconnect();
  }, [hasGrid]); // eslint-disable-line react-hooks/exhaustive-deps

  const needs = inv ? inv.counts.needsYou + inv.counts.done : 0;
  const chips: [Filter, string, number | null, string][] = [
    ["all", "Tutte", inv?.sessions.length ?? null, ""],
    ["needs", "Ti aspettano", inv ? needs : null, inv?.counts.needsYou ? "hot" : needs ? "info" : ""],
    ["working", "Al lavoro", inv?.counts.working ?? null, inv?.counts.working ? "work" : ""],
  ];
  const servers = Object.values(summary).reduce((n, s) => n + sitesOf(s).length, 0);
  const tools: { label: string; full: string; icon: IconName; count?: number; onPick: () => void }[] = [
    { label: "Agenda", full: "Agenda", icon: "calendar", onPick: () => go({ name: "agenda" }) },
    { label: "Server", full: servers ? `Server accesi: ${servers}` : "Server accesi", icon: "globe", count: servers, onPick: () => go({ name: "ports" }) },
    { label: "Trova", full: "Trova nei prompt", icon: "search", onPick: () => go({ name: "find" }) },
    // le app del telefono: un iPad o un browser non le possono elencare né aprire
    ...(onPhone ? [{ label: "App", full: "App", icon: "apps" as const, onPick: () => go({ name: "apps" }) }] : []),
    // elencare quelle aperte vuole il root (aiutante in RecentsHelper.java): altrove il tasto non c'è
    ...(rooted() ? [{ label: "Recenti", full: "App aperte", icon: "layers" as const, onPick: () => go({ name: "recents" }) }] : []),
    ...(groups.length > 1 ? [{ label: "Ordina", full: "Sistema le card", icon: "move" as const, onPick: () => arrange() }] : []),
  ];
  const menuSessions = projectMenu ? (inv?.sessions ?? []).filter((s) => s.projectId === projectMenu.id) : [];

  return (
    <>
      {arr.arranging ? (
        <>
          <div className="home-head pc-arrange">
            <span className="pc-arrange-title">
              <Icon name="move" size={20} />
              <span>Sistema le card</span>
            </span>
            {order && (
              <button
                className="pc-tool pc-tool-text"
                onClick={() => {
                  setOrder(null);
                  save(ORDER_KEY, null);
                  toast("Ordine automatico: prima chi ti aspetta");
                }}
              >
                Automatico
              </button>
            )}
            <button className="pc-tool pc-tool-text pc-done" onClick={() => arr.setArranging(false)}>
              Fatto
            </button>
          </div>
          <div className="home-filters pc-arrange-sub">
            {selected ? (
              <>
                <span className="pc-hint">
                  <b>{selected.project.name}</b>: frecce, o trascinala
                </span>
                <span className="pc-arrows">
                  {(["left", "up", "down", "right"] as Dir[]).map((d) => (
                    <button key={d} className="pc-tool" disabled={!arr.avail[d]} onClick={() => arr.step(d)} aria-label={STEP_LABEL[d]} title={STEP_LABEL[d]}>
                      <Icon name={d} size={18} />
                    </button>
                  ))}
                </span>
              </>
            ) : (
              <span className="pc-hint">Trascina le card dove vuoi; la maniglia nell'angolo cambia la misura</span>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="home-head">
            <input className="search" placeholder="Cerca sessioni" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button className="pc-tool pc-done" onClick={() => newSession()} aria-label="Nuova sessione">
              <Icon name="plus" size={22} />
            </button>
            <button className="pc-tool" onClick={() => go({ name: "settings" })} aria-label="Impostazioni">
              <Icon name="settings" size={20} />
            </button>
          </div>
          <div className="home-bar">
            <div className="home-filters">
              {chips.map(([f, label, count, tone]) => (
                <button key={f} className={`chip count${filter === f ? " on" : ""}${tone ? ` ${tone}` : ""}`} onClick={() => setFilter(f)}>
                  {label}
                  {count !== null && <b>{count}</b>}
                </button>
              ))}
            </div>
            <nav className="home-tools" aria-label="Strumenti">
              {tools.map((t) => (
                <button key={t.label} className="home-tool" onClick={t.onPick} aria-label={t.full}>
                  <span className="home-tool-icon">
                    <Icon name={t.icon} size={19} />
                    {t.count ? <b>{t.count}</b> : null}
                  </span>
                  {t.label}
                </button>
              ))}
            </nav>
          </div>
        </>
      )}
      {!cell.paired() ? (
        <button className="btn primary" onClick={() => cell.setup()}>
          Collega questo telefono al Mac
        </button>
      ) : (
        error && <div className="banner">{error}</div>
      )}

      <main className="scroll home-list">
        {!inv && <Skeleton rows={6} />}
        {groups.length > 0 && (
          <div className={arr.arranging ? "pcards arranging" : "pcards"} {...arr.rowProps} ref={setGrid}>
            {arr.order.map((id) => {
              const g = byId.get(id);
              if (!g) return null;
              const { project, sessions, pins } = g;
              return (
                <ProjectCard
                  key={project.id}
                  project={project}
                  sessions={sessions}
                  pins={pins}
                  summary={summary[project.id]}
                  open={expanded === project.id}
                  size={sizeOf(project.id)}
                  cols={cols}
                  step={metrics}
                  mode={arr.picked === id ? "picked" : arr.selected === id ? "selected" : arr.arranging ? "arranging" : undefined}
                  onSize={(k, live) => setSize(project.id, k, live)}
                  onToggle={() => toggle(project.id)}
                  onSession={open}
                  onSessionMenu={setMenu}
                  onMenu={() => setProjectMenu(project)}
                  onNew={() => newSession(project.id)}
                  onPage={() => go({ name: "project", projectId: project.id })}
                  onPick={() => arr.setSelected(id)}
                  go={go}
                />
              );
            })}
          </div>
        )}
        {inv && !groups.length && <p className="empty">{query || filter !== "all" ? "Niente qui." : "Nessuna sessione aperta sul Mac."}</p>}
        {others.length > 0 && (
          <section className="group others">
            <div className="group-name pad">Altri progetti</div>
            {others.map((p) => (
              <button key={p.id} className="other-project" onClick={() => go({ name: "project", projectId: p.id })}>
                <Icon name="folder" size={18} />
                <span className="other-body">
                  <span>{p.name}</span>
                  <ProjectStatus summary={summary[p.id]} />
                </span>
                <Icon name="right" size={16} />
              </button>
            ))}
          </section>
        )}
        {inv && (
          <button className="other-project closed-link" onClick={() => setSheet("previous")}>
            <Icon name="history" size={18} />
            <span className="other-body">
              <span>Sessioni chiuse</span>
            </span>
            <Icon name="right" size={16} />
          </button>
        )}
      </main>

      {menu && <SessionMenu s={menu} close={() => setMenu(null)} open={() => open(menu)} />}
      {sheet === "new" && inv && <NewSession inv={inv} projectId={newIn} close={() => setSheet(null)} addProject={newIn ? undefined : () => setSheet("addProject")} />}
      {sheet === "addProject" && <AddProjectSheet close={() => setSheet(null)} />}
      {sheet === "previous" && <PreviousSessions close={() => setSheet(null)} />}
      {projectMenu && (
        <ProjectMenu
          project={projectMenu}
          sessions={menuSessions}
          summary={summary[projectMenu.id]}
          go={go}
          close={() => setProjectMenu(null)}
          onNew={() => newSession(projectMenu.id)}
          size={sizeOf(projectMenu.id)}
          onSize={(k) => setSize(projectMenu.id, k)}
          onArrange={groups.length > 1 ? () => arrange(projectMenu.id) : undefined}
        />
      )}
    </>
  );
}
