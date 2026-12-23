// Trova prompt: tutti i prompt mandati agli agenti su questo Mac (la GUI di `gx f`).
// Dal dettaglio: preferito, copia, Riprendi (apre la sessione o la riavvia) e Fork verso un altro agente.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { View } from "../App";
import { copyText } from "../chat/copy";
import { ago, hub, useInventory, type PromptRow, type PromptSearch } from "../hub";
import { IconButton, ScreenHeader, Sheet, Skeleton, useRunner, useToast } from "../ui";

const AGENT: Record<string, string> = { claude: "Claude", codex: "Codex", pi: "Pi", opencode: "OpenCode", cursor: "Cursor", grok: "Grok" };
const agentName = (a: string) => AGENT[a] ?? a;
/** Gli agenti in cui Ghostex sa fare il Fork di un prompt (provati con resolve-agent-prompt-launch, 10.45):
 *  gli altri rispondono "Unknown agent", zcode non accetta un prompt iniziale. */
const FORKABLE = new Set(["claude", "codex", "cursor", "pi", "opencode", "copilot", "droid", "grok", "antigravity"]);
const when = (ts: number) => ago(new Date(ts * 1000).toISOString());

/** Il testo con le parti trovate evidenziate. `highlights` sono offset in byte UTF-8, uno per byte. */
export function Highlighted({ text, highlights }: { text: string; highlights: number[] }) {
  if (!highlights.length) return <>{text}</>;
  const marked = new Set(highlights);
  const enc = new TextEncoder();
  const out: ReactNode[] = [];
  let byte = 0;
  let run = "";
  let on = false;
  const flush = () => {
    if (run) out.push(on ? <mark key={out.length}>{run}</mark> : run);
    run = "";
  };
  for (const ch of text) {
    const hit = marked.has(byte);
    if (hit !== on) {
      flush();
      on = hit;
    }
    run += ch;
    byte += enc.encode(ch).length;
  }
  flush();
  return <>{out}</>;
}

function Detail({ row, close, go, onFavorite }: { row: PromptRow; close: () => void; go: (v: View) => void; onFavorite: (f: boolean) => void }) {
  const run = useRunner();
  const toast = useToast();
  const { inv } = useInventory();
  const [text, setText] = useState<string | null>(row.truncated ? null : row.text);
  const [favorite, setFavorite] = useState(row.favorite);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (row.truncated) hub.promptText(row.key).then((r) => setText(r.text), () => setText(row.text));
  }, [row]);

  const star = () =>
    run(async () => {
      const next = !favorite;
      setFavorite(next); // subito, e si torna indietro se il Mac dice di no
      try {
        const r = await hub.promptFavorite(row.key, next);
        setFavorite(r.favorite);
        onFavorite(r.favorite);
      } catch (e) {
        setFavorite(!next);
        throw e;
      }
    });
  const launch = async (action: "resume" | "fork", agent?: string) => {
    setBusy(true);
    await run(async () => {
      const r = await hub.promptLaunch(row.key, action, agent, action === "fork" ? `Fork · ${row.title}` : row.title);
      close();
      if (r.mode === "focus" || r.sessionId) go({ name: "session", id: r.sessionId! });
      else {
        toast(`${agentName(r.agent ?? "")} avviato sul Mac`);
        go({ name: "sessions" });
      }
    });
    setBusy(false);
  };
  // Prima gli agenti più usati, come in Nuova sessione
  const agents = [...(inv?.agents ?? [])].filter((a) => FORKABLE.has(a.id)).sort((a, b) => Number(b.id === "claude") - Number(a.id === "claude") || Number(b.id === "codex") - Number(a.id === "codex")).slice(0, 6);

  return (
    <Sheet title={row.title || "Prompt"} onClose={close}>
      <div className="sheet-detail">
        {row.projectName} · {agentName(row.agent)} · {when(row.ts)}
      </div>
      <div className="prompt-full">{text ?? "Carico…"}</div>
      <div className="sheet-row">
        <button className="btn" onClick={star}>
          {favorite ? "★ Preferito" : "☆ Preferito"}
        </button>
        <button className="btn" onClick={() => text && copyText(text) && toast("Copiato")} disabled={!text}>
          Copia
        </button>
      </div>
      <div className="sheet-actions">
        <button disabled={busy} onClick={() => launch("resume")}>
          Riprendi la sessione
        </button>
      </div>
      <div className="sheet-label">Fork: rilancia il prompt con</div>
      <div className="chips wrap">
        {agents.map((a) => (
          <button key={a.id} className="chip" disabled={busy} onClick={() => launch("fork", a.id)}>
            {a.name}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

export function Find({ back, go, project: initialProject }: { back: () => void; go: (v: View) => void; project?: string }) {
  const [query, setQuery] = useState("");
  const [agents, setAgents] = useState<string[]>([]);
  const [project, setProject] = useState(initialProject ?? "");
  const [data, setData] = useState<PromptSearch | null>(null);
  const [facets, setFacets] = useState<Pick<PromptSearch, "agents" | "projects">>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<PromptRow | null>(null);
  const seq = useRef(0);

  const load = async (offset: number, refresh = false) => {
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const r = await hub.prompts({ q: query.trim(), agents, project, offset, facets: !facets.projects, refresh });
      if (my !== seq.current) return; // è arrivata una ricerca più nuova
      if (r.agents || r.projects) setFacets({ agents: r.agents, projects: r.projects });
      setData((prev) => (offset && prev ? { ...r, rows: [...prev.rows, ...r.rows] } : r));
    } catch (e) {
      if (my === seq.current) setError((e as Error).message);
    } finally {
      if (my === seq.current) setLoading(false);
    }
  };
  useEffect(() => {
    const t = setTimeout(() => load(0), query ? 150 : 0);
    return () => clearTimeout(t);
  }, [query, agents.join(","), project]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleAgent = (a: string) => setAgents((list) => (list.includes(a) ? list.filter((x) => x !== a) : [...list, a]));
  const setFav = (key: string, favorite: boolean) => setData((d) => d && { ...d, rows: d.rows.map((r) => (r.key === key ? { ...r, favorite } : r)) });

  return (
    <>
      <ScreenHeader
        back={back}
        title="Trova prompt"
        meta={data ? `${data.matched} di ${data.total}` : "cerco…"}
        actions={<IconButton icon="refresh" label="Aggiorna l'indice" onClick={() => load(0, true)} disabled={loading} />}
      />
      <input className="search" placeholder="Cerca nei prompt" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="chips">
        {(facets.agents ?? []).map((a) => (
          <button key={a.agent} className={`chip${agents.includes(a.agent) ? " on" : ""}`} onClick={() => toggleAgent(a.agent)}>
            <span className="agent-dot" style={{ background: a.color }} />
            {agentName(a.agent)}
          </button>
        ))}
        <select className={`chip select${project ? " on" : ""}`} value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">Tutti i progetti</option>
          {(facets.projects ?? []).map((p) => (
            <option key={p.path} value={p.path}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {error && <div className="banner">{error}</div>}
      <main className="scroll files">
        {!data && !error && <Skeleton rows={6} />}
        {data?.rows.length === 0 && <p className="empty">Nessun prompt trovato.</p>}
        {data?.rows.map((r) => (
          <button key={r.key} className="prompt-row" onClick={() => setOpen(r)}>
            <span className="prompt-text">
              <Highlighted text={r.text} highlights={r.highlights} />
            </span>
            <span className="row-meta">
              <span className="agent-dot" style={{ background: r.agentColor }} />
              {r.projectName} · {agentName(r.agent)} · {when(r.ts)}
              {r.favorite && <span className="star"> ★</span>}
            </span>
          </button>
        ))}
        {data && data.rows.length < data.matched && (
          <button className="btn more" disabled={loading} onClick={() => load(data.rows.length)}>
            {loading ? "Carico…" : `Altri ${Math.min(data.pageSize, data.matched - data.rows.length)}`}
          </button>
        )}
      </main>
      {open && <Detail row={open} close={() => setOpen(null)} go={go} onFavorite={(f) => setFav(open.key, f)} />}
    </>
  );
}
