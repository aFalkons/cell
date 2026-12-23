// Coordinatori di Ghostex: un agente che passa il lavoro a sessioni "thread" (i worker) e ti riferisce.
// Qui: i thread di un coordinatore raggruppati per stato, con apri / chiudi / riapri, e la creazione di un coordinatore.
import { useEffect, useState } from "react";
import { hub, useInventory, type CoordinatorStatus } from "../hub";
import { Sheet, useRunner } from "../ui";

const STATES: [string, string][] = [
  ["waiting", "Ti aspettano"],
  ["finished", "Hanno finito"],
  ["working", "Al lavoro"],
  ["sleeping", "Dormono"],
  ["closed", "Chiusi"],
  ["done", "Fatti"],
];
const stateOf = (s: string) => (STATES.some(([k]) => k === s) ? s : s.includes("wait") ? "waiting" : s.includes("finish") ? "finished" : s);
const openSession = (id: string) => {
  location.hash = `#/s/${id}`;
};

export function WorkersSheet({ id, close }: { id: string; close: () => void }) {
  const run = useRunner();
  const [data, setData] = useState<CoordinatorStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => hub.coordinator(id).then(setData, (e) => setError((e as Error).message));
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = (body: { action: string; threadId?: string }, ok: string) => run(async () => (await hub.threadAction(id, body), load()), ok);

  const threads = data?.threads ?? [];
  const groups = STATES.map(([k, label]) => ({ k, label, items: threads.filter((t) => stateOf(t.state) === k) })).filter((g) => g.items.length);
  const other = threads.filter((t) => !STATES.some(([k]) => k === stateOf(t.state)));
  if (other.length) groups.push({ k: "other", label: "Altro", items: other });

  return (
    <Sheet title="Worker del coordinatore" onClose={close}>
      {error && <div className="banner">{error}</div>}
      {!data && !error && <p className="empty">Carico…</p>}
      {data?.coordinator.goal && (
        <div className="sheet-detail">
          <b>Obiettivo:</b> {data.coordinator.goal}
        </div>
      )}
      {data && !threads.length && <p className="empty">Ancora nessun thread: il coordinatore li avvia quando c'è lavoro.</p>}
      {groups.map((g) => (
        <section key={g.k}>
          <div className="sheet-label">
            {g.label} · {g.items.length}
          </div>
          <div className="pick-list">
            {g.items.map((t) => (
              <div key={t.sessionId} className="worker">
                <button className="pick" onClick={() => (close(), openSession(t.sessionId))}>
                  <span className="pick-label">{t.title || t.sessionId}</span>
                  {t.task && <span className="pick-hint">Compito: {t.task}</span>}
                  {t.lastReport && <span className="worker-report">{t.lastReport}</span>}
                </button>
                {g.k === "closed" || g.k === "done" ? (
                  <button className="worker-act" onClick={() => act({ action: "reopen", threadId: t.sessionId }, "Riaperto")}>
                    Riapri
                  </button>
                ) : (
                  <button className="worker-act" onClick={() => act({ action: "resolve", threadId: t.sessionId }, "Chiuso")}>
                    Chiudi
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
      {threads.length > 0 && (
        <div className="sheet-row">
          <button className="btn" onClick={() => act({ action: "seen" }, "Segnati come visti")}>
            Segna visti
          </button>
          <button className="btn" onClick={() => act({ action: "sleep" }, "Inattivi addormentati")}>
            Addormenta inattivi
          </button>
        </div>
      )}
    </Sheet>
  );
}

/** Nuovo coordinatore in un progetto: agente, modello, effort, obiettivo e (facoltativo) il primo compito. */
export function NewCoordinatorSheet({ projectId: initial, close, onCreated }: { projectId?: string; close: () => void; onCreated?: (projectId: string, sessionId: string | null) => void }) {
  const run = useRunner();
  const { inv } = useInventory();
  const [options, setOptions] = useState<Awaited<ReturnType<typeof hub.coordinatorOptions>> | null>(null);
  const [projectId, setProjectId] = useState(initial ?? (inv?.projects.find((p) => !p.builtIn) ?? inv?.projects[0])?.id ?? "");
  const [agent, setAgent] = useState("claude");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [task, setTask] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    hub.coordinatorOptions().then(setOptions, () => setOptions({ agents: [] }));
  }, []);
  const a = options?.agents.find((x) => x.agentId === agent);
  const m = a?.models?.find((x) => x.value === model) ?? a?.models?.find((x) => x.default);
  useEffect(() => {
    setModel(a?.models?.find((x) => x.default)?.value ?? "");
  }, [agent, options]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setEffort(m?.defaultEffort ?? "");
  }, [m?.value]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async () => {
    setBusy(true);
    let sessionId: string | null = null;
    if (await run(async () => ({ sessionId } = await hub.createCoordinator({ projectId, agent, model, effort, title, goal, task })), "Coordinatore avviato")) {
      close();
      if (onCreated) onCreated(projectId, sessionId);
      else if (sessionId) openSession(sessionId);
    }
    setBusy(false);
  };

  return (
    <Sheet title="Nuovo coordinatore" onClose={close}>
      <div className="sheet-detail">Un agente con cui parli: le cose veloci le fa lui, il lavoro vero lo passa a sessioni thread e ti riferisce.</div>
      <div className="sheet-label">Progetto</div>
      <div className="chips wrap">
        {inv?.projects.map((p) => (
          <button key={p.id} className={`chip${p.id === projectId ? " on" : ""}`} onClick={() => setProjectId(p.id)}>
            {p.name}
          </button>
        ))}
      </div>
      <div className="sheet-label">Agente</div>
      <div className="chips wrap">
        {options?.agents.slice(0, 8).map((x) => (
          <button key={x.agentId} className={`chip${x.agentId === agent ? " on" : ""}`} onClick={() => setAgent(x.agentId)}>
            {x.name}
          </button>
        ))}
      </div>
      {a?.models && a.models.length > 0 && (
        <>
          <div className="sheet-label">Modello</div>
          <div className="chips wrap">
            {a.models.map((x) => (
              <button key={x.value} className={`chip${x.value === model ? " on" : ""}`} onClick={() => setModel(x.value)}>
                {x.label}
              </button>
            ))}
          </div>
        </>
      )}
      {m?.efforts && m.efforts.length > 0 && (
        <>
          <div className="sheet-label">Effort</div>
          <div className="chips wrap">
            {m.efforts.map((x) => (
              <button key={x.value} className={`chip${x.value === effort ? " on" : ""}`} onClick={() => setEffort(x.value)}>
                {x.label}
              </button>
            ))}
          </div>
        </>
      )}
      <div className="sheet-label">Nome (facoltativo)</div>
      <input className="field" value={title} placeholder="Coordinatore" onChange={(e) => setTitle(e.target.value)} />
      <div className="sheet-label">Obiettivo (una riga, facoltativo)</div>
      <input className="field" value={goal} onChange={(e) => setGoal(e.target.value)} />
      <div className="sheet-label">Primo compito (facoltativo)</div>
      <textarea className="field" rows={3} value={task} placeholder="Cosa deve fare per primo" onChange={(e) => setTask(e.target.value)} />
      <div className="sheet-row">
        <button className="btn" onClick={close}>
          Annulla
        </button>
        <button className="btn primary" disabled={busy || !projectId || !options} onClick={create}>
          {busy ? "Avvio…" : "Avvia"}
        </button>
      </div>
    </Sheet>
  );
}
