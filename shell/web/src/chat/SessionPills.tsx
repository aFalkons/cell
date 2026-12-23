// Le pillole sotto la testata della sessione: modello ed effort, modalità, contesto, subagenti.
// Toccandole si cambia modello/effort/modalità (select-session-chat-model) o si vedono dettagli e subagenti
// (l'elenco e la vista dal vivo stanno in Subagents.tsx).
import { useEffect, useState } from "react";
import { hub, useInventory, type ModelMenu } from "../hub";
import { Icon } from "../icons";
import { ActionSheet, Sheet, useRunner } from "../ui";
import { ChatSearch } from "./ChatSearch";
import { CatchUpSheet, ExportSheet, NoteSheet } from "./SessionExtras";
import { WorkersSheet } from "./Workers";
import type { ChatDoc } from "./useChat";

const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const duration = (ms: number) => {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const until = (epochSec: number) => {
  const s = epochSec - Date.now() / 1000;
  if (s <= 0) return "ora";
  if (s < 3600) return `tra ${Math.ceil(s / 60)} min`;
  if (s < 86400) return `tra ${Math.round(s / 3600)} h`;
  return `tra ${Math.round(s / 86400)} giorni`;
};
const LIMIT: Record<string, string> = { fiveHour: "Limite 5 ore", sevenDay: "Limite 7 giorni", sevenDayOpus: "Limite 7 giorni (Opus)" };

function Ring({ percent }: { percent: number }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  const hot = percent >= 80 ? " hot" : percent >= 60 ? " warm" : "";
  return (
    <svg className={`ring${hot}`} viewBox="0 0 18 18" width="18" height="18" aria-hidden>
      <circle cx="9" cy="9" r={r} className="ring-bg" />
      <circle cx="9" cy="9" r={r} className="ring-fg" strokeDasharray={`${(c * Math.min(100, percent)) / 100} ${c}`} transform="rotate(-90 9 9)" />
    </svg>
  );
}

function ModelSheet({ id, doc, close }: { id: string; doc: ChatDoc; close: () => void }) {
  const run = useRunner();
  const [menu, setMenu] = useState<ModelMenu | null>(null);
  const [model, setModel] = useState(doc.options.modelValue);
  const [effort, setEffort] = useState(doc.options.effortValue);
  const [fast, setFast] = useState(doc.options.fast);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    hub.models(doc.agent).then(setMenu, () => setMenu(null));
  }, [doc.agent]);
  const chosen = menu?.models.find((m) => m.value === model);
  // L'effort scelto non esiste per il nuovo modello (es. ultracode su Haiku): si passa al suo predefinito
  useEffect(() => {
    if (chosen && !chosen.efforts.includes(effort)) setEffort(chosen.defaultEffort ?? chosen.efforts[0] ?? "");
  }, [chosen]); // eslint-disable-line react-hooks/exhaustive-deps

  const changed = model !== doc.options.modelValue || effort !== doc.options.effortValue || fast !== doc.options.fast;
  const apply = async () => {
    setBusy(true);
    // Si manda solo quello che cambia; l'hub sa se l'effort va col modello (Codex…) o da solo (/effort di Claude)
    const body: Record<string, unknown> = { defer: doc.working, currentModel: doc.options.modelValue };
    if (model !== doc.options.modelValue) body.model = model;
    if (effort && effort !== doc.options.effortValue) body.effort = effort;
    if (fast !== doc.options.fast) body.fast = fast;
    if (await run(() => hub.action(id, "model", body), doc.working ? "Cambio appena l'agente finisce" : "Fatto")) close();
    setBusy(false);
  };

  return (
    <Sheet title="Modello" onClose={close}>
      {!menu && <p className="empty">Carico…</p>}
      {menu && !menu.models.length && <p className="empty">Per questo agente il modello si cambia dal terminale.</p>}
      <div className="pick-list">
        {menu?.models.map((m) => (
          <button key={m.value} className={`pick${m.value === model ? " on" : ""}`} onClick={() => setModel(m.value)}>
            <span className="pick-label">{m.label}</span>
            <span className="pick-hint">{m.description}</span>
          </button>
        ))}
      </div>
      {chosen && chosen.efforts.length > 0 && (
        <>
          <div className="sheet-label">Effort</div>
          {menu?.effortIsDefault && <div className="sheet-detail">Con Claude l'effort scelto diventa anche il predefinito per le nuove sessioni.</div>}
          <div className="chips wrap">
            {chosen.efforts.map((e) => (
              <button key={e} className={`chip${e === effort ? " on" : ""}`} onClick={() => setEffort(e)}>
                {menu?.effortLabels[e] ?? e}
              </button>
            ))}
          </div>
        </>
      )}
      {chosen?.fast && (
        <label className="check">
          <input type="checkbox" checked={fast} onChange={(e) => setFast(e.target.checked)} /> Fast mode <small>{menu?.fastNotes}</small>
        </label>
      )}
      <div className="sheet-row">
        <button className="btn" onClick={close}>
          Annulla
        </button>
        <button className="btn primary" disabled={!changed || busy || !chosen} onClick={apply}>
          Applica
        </button>
      </div>
    </Sheet>
  );
}

function ModeSheet({ id, doc, close }: { id: string; doc: ChatDoc; close: () => void }) {
  const run = useRunner();
  const [menu, setMenu] = useState<ModelMenu | null>(null);
  useEffect(() => {
    hub.models(doc.agent).then(setMenu, () => setMenu(null));
  }, [doc.agent]);
  const pick = async (mode: string) => {
    if (await run(() => hub.action(id, "model", { mode, defer: doc.working }), "Modalità cambiata")) close();
  };
  return (
    <Sheet title="Modalità" onClose={close}>
      {!menu && <p className="empty">Carico…</p>}
      {menu && !menu.modes.length && <p className="empty">Per questo agente la modalità si cambia dal terminale.</p>}
      <div className="pick-list">
        {menu?.modes.map((m) => {
          const off = doc.unavailableModes.find((u) => u.value === m.value);
          return (
            <button key={m.value} className={`pick${m.value === doc.options.modeValue ? " on" : ""}`} disabled={!!off} onClick={() => pick(m.value)}>
              <span className="pick-label">{m.label}</span>
              <span className="pick-hint">{off ? off.why : m.hint}</span>
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

function DetailsSheet({ doc, close }: { doc: ChatDoc; close: () => void }) {
  const s = doc.stats;
  const rows: [string, string][] = [];
  if (doc.context) rows.push(["Contesto", `${doc.context.percent}% · ${tokens(doc.context.used)} di ${tokens(doc.context.window)} token`]);
  rows.push(["Modello", [doc.options.model, doc.options.effort, doc.options.fast ? "fast" : ""].filter(Boolean).join(" · ")]);
  if (doc.options.mode) rows.push(["Modalità", doc.options.mode]);
  if (s?.costUsd != null) rows.push(["Costo", `$${s.costUsd.toFixed(2)}`]);
  if (s?.durationMs != null) rows.push(["Durata", `${duration(s.durationMs)}${s.apiDurationMs != null ? ` · API ${duration(s.apiDurationMs)}` : ""}`]);
  if (s?.linesAdded != null) rows.push(["Righe", `+${s.linesAdded} −${s.linesRemoved ?? 0}`]);
  for (const l of s?.limits ?? []) rows.push([LIMIT[l.name] ?? l.name, `${l.percent}%${l.resetsAt ? ` · si azzera ${until(l.resetsAt)}` : ""}`]);
  if (s?.cache)
    rows.push([
      "Cache del prompt",
      `${s.cache.warm ? "calda" : "fredda"}${s.cache.expiresAt && s.cache.warm ? ` · scade ${until(s.cache.expiresAt)}` : ""}${s.cache.hitRatio != null ? ` · ${Math.round(s.cache.hitRatio * 100)}% riuso` : ""}`,
    ]);
  return (
    <Sheet title="Dettagli sessione" onClose={close}>
      {doc.context && (
        <div className="ctx-bar">
          <span style={{ width: `${Math.min(100, doc.context.percent)}%` }} />
        </div>
      )}
      <dl className="details">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </Sheet>
  );
}

/** subagents / onSubagents: quanti subagenti ha lanciato la sessione (chat/Subagents.tsx) e cosa apre la pillola. */
export function SessionPills({ id, doc, subagents = 0, running = 0, onSubagents }: { id: string; doc: ChatDoc; subagents?: number; running?: number; onSubagents?: () => void }) {
  const [sheet, setSheet] = useState<"model" | "mode" | "details" | "search" | "catchup" | "note" | "export" | "more" | "workers" | null>(null);
  const close = () => setSheet(null);
  const { inv } = useInventory();
  const me = inv?.sessions.find((x) => x.id === id);
  const role = me?.role ?? null;
  const coordinatorId = me?.coordinatorId ?? null;
  const threads = role === "coordinator" ? (inv?.sessions.filter((x) => x.coordinatorId === id).length ?? 0) : 0;
  return (
    <>
      <div className="pills">
        <button className="pill pill-icon" onClick={() => setSheet("search")} aria-label="Cerca nella chat">
          <Icon name="search" size={15} />
        </button>
        {doc.options.model && (
          <button className="pill" onClick={() => setSheet("model")}>
            {doc.options.model}
            {doc.options.effort && <span className="pill-dim"> · {doc.options.effort}</span>}
            {doc.options.fast && " ⚡"}
          </button>
        )}
        {doc.options.mode && (
          <button className="pill" onClick={() => setSheet("mode")}>
            {doc.options.mode}
          </button>
        )}
        {(doc.context || doc.stats) && (
          <button className="pill" onClick={() => setSheet("details")} aria-label="Dettagli sessione">
            {doc.context ? (
              <>
                <Ring percent={doc.context.percent} /> {doc.context.percent}%
              </>
            ) : (
              "Dettagli"
            )}
          </button>
        )}
        {subagents > 0 && onSubagents && (
          <button className="pill" onClick={onSubagents}>
            {running > 0 ? <span className="spinner small" /> : <Icon name="agent" size={14} />} {subagents === 1 ? "1 subagente" : `${subagents} subagenti`}
            {running > 0 && <span className="pill-dim"> · {running} al lavoro</span>}
          </button>
        )}
        {role === "coordinator" && (
          <button className="pill" onClick={() => setSheet("workers")}>
            Worker{threads ? ` · ${threads}` : ""}
          </button>
        )}
        {role === "thread" && coordinatorId && (
          <button className="pill" onClick={() => (location.hash = `#/s/${coordinatorId}`)}>
            ↑ Coordinatore
          </button>
        )}
        <button className="pill" onClick={() => setSheet("more")}>
          Altro
        </button>
      </div>
      {sheet === "model" && <ModelSheet id={id} doc={doc} close={close} />}
      {sheet === "mode" && <ModeSheet id={id} doc={doc} close={close} />}
      {sheet === "details" && <DetailsSheet doc={doc} close={close} />}
      {sheet === "search" && <ChatSearch id={id} close={close} />}
      {sheet === "catchup" && <CatchUpSheet id={id} close={close} />}
      {sheet === "note" && <NoteSheet id={id} close={close} />}
      {sheet === "export" && <ExportSheet id={id} close={close} />}
      {sheet === "workers" && <WorkersSheet id={id} close={close} />}
      {sheet === "more" && (
        <ActionSheet
          title="Altro"
          onClose={close}
          actions={[
            { label: "Riassunto (Catch me up)", keepOpen: true, onPick: () => setSheet("catchup") },
            { label: "Nota della sessione", keepOpen: true, onPick: () => setSheet("note") },
            { label: "Esporta / passa a un agente", keepOpen: true, onPick: () => setSheet("export") },
          ]}
        />
      )}
    </>
  );
}
