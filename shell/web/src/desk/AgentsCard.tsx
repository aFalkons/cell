// Gli agenti in una card, nella Home e fra i tasti: quanti aspettano, lavorano o sono fermi e, sotto, tutti quanti in
// un elenco che si scorre, con quello che sta facendo ognuno.
// - Un tocco su un agente apre lui nella sezione Agenti (la sua chat, accanto alla card); la testata apre la sezione.
// - Un tocco su un numero ("4 al lavoro") tiene solo quelli; un altro tocco li rimette tutti.
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { AgentMark, stateOf, type StateKey } from "../board/Board";
import { ago, useInventory, type Session } from "../hub";
import { Icon } from "../icons";
import { useAgentSteps } from "./agentSteps";
import { PageLive } from "./glance";
import "../styles/w-agents.css";

const RANK: StateKey[] = ["wait", "err", "work", "done", "idle"];
const WORD: Record<StateKey, [string, string]> = {
  wait: ["ti aspetta", "ti aspettano"],
  err: ["errore", "errori"],
  work: ["al lavoro", "al lavoro"],
  done: ["ha finito", "hanno finito"],
  idle: ["fermo", "fermi"],
};

export function AgentsCard({ now, waiting = 0, onOpen, onAgent }: { now: number; waiting?: number; onOpen: () => void; onAgent: (id: string) => void }) {
  const { inv } = useInventory();
  const [only, setOnly] = useState<StateKey | null>(null);
  const agents = useMemo(
    () =>
      (inv?.sessions ?? [])
        .filter((s) => s.agent && s.kind !== "terminal")
        .sort((a, b) => RANK.indexOf(stateOf(a).key) - RANK.indexOf(stateOf(b).key) || b.lastAt.localeCompare(a.lastAt)),
    [inv],
  );
  const by = { wait: 0, err: 0, work: 0, done: 0, idle: 0 } as Record<StateKey, number>;
  for (const s of agents) by[stateOf(s).key]++;
  const names = useMemo(() => new Map((inv?.projects ?? []).map((p) => [p.id, p.name])), [inv]);
  // un filtro rimasto senza nessuno (hanno finito tutti) si toglie da solo
  const filter = only && by[only] ? only : null;
  const shown = filter ? agents.filter((s) => stateOf(s).key === filter) : agents;

  // le righe comparse sullo schermo: solo di quelle si va a leggere cosa fanno
  const list = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const ids = shown.map((s) => s.id).join(",");
  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (es) => {
        const ids = es.filter((e) => e.isIntersecting).map((e) => (e.target as HTMLElement).dataset.id!);
        if (ids.length) setSeen((old) => (ids.every((i) => old.has(i)) ? old : new Set([...old, ...ids])));
      },
      { root, rootMargin: "60px 0px" },
    );
    root.querySelectorAll("[data-id]").forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [ids]);
  const step = useAgentSteps(agents, seen, useContext(PageLive));

  return (
    <div className={`dk-card dk-agents-card${waiting || by.wait ? " hot" : ""}`}>
      <button className="dk-card-head wa-head" onClick={onOpen} aria-label="Apri la sezione Agenti">
        <Icon name="agent" size={16} />
        <b>Agenti</b>
        <span className="dk-card-more">
          {agents.length || ""} <Icon name="right" size={14} />
        </span>
      </button>
      {!inv ? (
        <span className="dk-muted">Chiedo al Mac…</span>
      ) : !agents.length ? (
        <span className="dk-muted">Nessun agente aperto. Tocca Agenti per farne partire uno.</span>
      ) : (
        <>
          <div className={`dk-counts wa-counts${filter ? " filtered" : ""}`} role="group" aria-label="Mostra solo">
            {RANK.filter((k) => by[k]).map((k) => (
              <button key={k} className={`dk-count st-${k}${filter === k ? " on" : ""}`} aria-pressed={filter === k} onClick={() => (setOnly(filter === k ? null : k), list.current?.scrollTo({ top: 0 }))}>
                <b>{by[k]}</b> {WORD[k][by[k] === 1 ? 0 : 1]}
              </button>
            ))}
          </div>
          <div className="dk-agent-list wa-list" ref={list}>
            {shown.map((s) => (
              <AgentRow key={s.id} s={s} now={now} project={names.get(s.projectId) ?? ""} step={step(s)} onOpen={() => onAgent(s.id)} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function AgentRow({ s, now, project, step, onOpen }: { s: Session; now: number; project: string; step: ReturnType<ReturnType<typeof useAgentSteps>>; onOpen: () => void }) {
  const st = stateOf(s);
  const subs = s.subagents?.running ?? 0;
  return (
    <button className={`dk-agent wa-row st-${st.key}`} data-id={s.id} onClick={onOpen}>
      <AgentMark s={s} size={28} />
      <span className="dk-agent-text">
        <b>{s.title || "Sessione senza titolo"}</b>
        <small>
          {project}
          {subs ? ` · ${subs} ${subs === 1 ? "subagente" : "subagenti"} al lavoro` : ""}
          {s.queued ? ` · ${s.queued} in coda` : ""}
        </small>
        {/* la riga c'è anche mentre si legge: se comparisse dopo, l'elenco salterebbe sotto il dito */}
        <span className={`wa-step t-${step?.tone ?? "none"}`}>
          {step?.icon && <Icon name={step.icon} size={12} />}
          <span>{step ? step.text : step === null ? "Ancora niente in questa sessione" : "…"}</span>
        </span>
      </span>
      <span className="dk-agent-state">
        <span className="wa-state">{st.label}</span>
        <small>{ago(st.key === "work" ? s.workingSince || s.lastAt : s.lastAt, now)}</small>
      </span>
    </button>
  );
}
