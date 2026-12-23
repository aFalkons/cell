// Widget del Mac, tutti senza permessi speciali:
// comando (output di uno script), grafico, anello, disco, tutte le app, in onda, luminosità, processi, testi.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Icon } from "../../icons";
import { PromptSheet, useToast } from "../../ui";
import { audio, elapsedNow, useAudio, type Media } from "../audio";
import { appIconUrl, deckApi, type MacApp } from "../deckApi";
import { gb, rateShort, useSharedPoll, type MacStats } from "../glance";
import { opt, type WidgetProps } from "../widgets";
import "../../styles/w-mac.css";

const errText = (e: unknown) => (e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message);
async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(d.error ?? `l'hub ha risposto ${r.status}`);
  return d;
}

/** Una card che si tocca ma che dentro scorre: un <button> non va bene (in certi browser il contenuto non scorre). */
const asButton = (fn: () => void) => ({
  role: "button",
  tabIndex: 0,
  onClick: fn,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    fn();
  },
});
/** "3,6" e non "3.6" */
const gbIt = (b: number) => gb(b).replace(".", ",");

// ------------------------------------------------------------------ comando

type Output = { output: string; code: number | null; at: number; ms: number; running: boolean };

/** L'output di un comando sul Mac, rifatto ogni N secondi; un tocco lo rilancia. Un output corto diventa un numero grande. */
export function CommandWidget(p: WidgetProps) {
  const title = opt(p, "title", "");
  const has = !!opt(p, "command", "").trim();
  const url = has ? `/api/deck/output?page=${encodeURIComponent(p.pageId)}&id=${encodeURIComponent(p.item.id)}` : null;
  const { data, error, refresh } = useSharedPoll<Output>(url, 5000);
  const [asking, setAsking] = useState(false);
  if (!has)
    return (
      <>
        <button className="dk-card wd-wait" onClick={() => setAsking(true)} aria-label="Scrivi il comando">
          <Icon name="terminal" size={18} />
          Tocca e scrivi il comando
        </button>
        {asking && <PromptSheet title="Comando da rifare sul Mac (zsh)" initial="" confirm="Usa questo" onClose={() => setAsking(false)} onSubmit={(command) => p.setOptions({ command })} />}
      </>
    );
  return <CommandOutput title={title} url={url!} data={data} error={error} refresh={refresh} />;
}

function CommandOutput({ title, url, data, error, refresh }: { title: string; url: string; data: Output | null; error: string | null; refresh: () => void }) {
  const toast = useToast();
  const [forcing, setForcing] = useState(false);
  const text = (data?.output ?? "").replace(/\s+$/, "");
  const big = text.length > 0 && text.length <= 14 && !text.includes("\n");
  // se l'output è lungo si vede la fine, come in un terminale; se hai scorso in su resta dov'eri
  const out = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = out.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [text, big]);
  const rows = text.split("\n");
  const fit = { "--rows": rows.length, "--cols": Math.max(12, ...rows.map((r) => r.length)) } as CSSProperties;
  const force = () => {
    setForcing(true);
    atEnd.current = true;
    out.current?.scrollTo({ top: out.current.scrollHeight });
    fetch(`${url}&force=1`)
      .then(
        async (r) => r.ok || toast(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `l'hub ha risposto ${r.status}`, true),
        (e) => toast(errText(e), true),
      )
      .finally(() => setTimeout(() => (refresh(), setForcing(false)), 1500));
  };
  const ago = data?.at ? Math.max(0, Math.round((Date.now() - data.at) / 1000)) : null;
  const when = ago == null ? "" : ago < 60 ? `${ago} s fa` : ago < 5400 ? `${Math.round(ago / 60)} min fa` : `${Math.round(ago / 3600)} h fa`;
  return (
    <div className={`dk-card wm-cmd${data && data.code ? " err" : ""}`} {...asButton(force)} aria-label={`${title || "Comando"}: rilancia`}>
      {title && <span className="wm-title">{title}</span>}
      {big ? (
        <b className="wm-big">{text}</b>
      ) : (
        <pre
          ref={out}
          className="wm-out"
          style={fit}
          onScroll={(e) => {
            const el = e.currentTarget;
            atEnd.current = el.scrollTop + el.clientHeight > el.scrollHeight - 12;
          }}
        >
          {text || (error ?? (!data || data.running ? "…" : "nessun output"))}
        </pre>
      )}
      <small className="wm-foot">
        {[data?.running || forcing ? "in aggiornamento…" : when, data?.code ? `errore ${data.code}` : "", data && error ? error : ""].filter(Boolean).join(" · ")}
      </small>
    </div>
  );
}

// ------------------------------------------------------------------ grafico e anello

type WithHistory = MacStats & { history?: { t: number; cpu: number | null; mem: number | null; rx: number | null; tx: number | null }[] };
const METRIC: Record<string, { label: string; unit: string; pick: (h: NonNullable<WithHistory["history"]>[number]) => number | null; now: (m: WithHistory) => number | null; max?: number }> = {
  cpu: { label: "CPU", unit: "%", pick: (h) => h.cpu, now: (m) => m.cpu, max: 100 },
  mem: { label: "Memoria", unit: "%", pick: (h) => h.mem, now: (m) => (m.mem ? Math.round((m.mem.used / m.mem.total) * 100) : null), max: 100 },
  rx: { label: "Download", unit: "", pick: (h) => h.rx, now: (m) => m.net?.rx ?? null },
  tx: { label: "Upload", unit: "", pick: (h) => h.tx, now: (m) => m.net?.tx ?? null },
};

/** "25 min", "3 h" */
const spanOf = (ms: number) => (ms < 90 * 60_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / 3_600_000)} h`);

/** Gli ultimi minuti di un valore del Mac; un tocco passa al prossimo (CPU, memoria, download, upload). */
export function ChartWidget(p: WidgetProps) {
  const saved = opt(p, "metric", "cpu");
  const key = saved in METRIC ? saved : "cpu";
  const m = METRIC[key];
  const { data, error } = useSharedPoll<WithHistory>("/api/mac?history=1", 3000);
  const hist = (data?.history ?? []).map((h) => ({ t: h.t, v: m.pick(h) })).filter((h): h is { t: number; v: number } => h.v != null);
  const pts = hist.map((h) => h.v);
  // se l'ultima lettura manca (l'hub a volte non legge la CPU) vale l'ultima buona dello storico
  const now = (data ? m.now(data) : null) ?? pts[pts.length - 1] ?? null;
  const lo = Math.min(...pts);
  const hi = Math.max(...pts);
  const avg = pts.length ? pts.reduce((a, b) => a + b, 0) / pts.length : 0;
  const max = m.max ?? Math.max(1, ...pts) * 1.15;
  const w = 100;
  const h = 40;
  const y = (v: number) => h - (v / max) * h;
  const line = pts.map((v, i) => `${(i / Math.max(1, pts.length - 1)) * w},${y(v)}`).join(" ");
  const fmt = (v: number) => (m.unit === "%" ? `${Math.round(v)}%` : `${rateShort(Math.round(v))}/s`);
  const keys = Object.keys(METRIC);
  const next = keys[(keys.indexOf(key) + 1) % keys.length];
  return (
    <button className={`dk-card wm-chart m-${key}`} onClick={() => p.setOptions({ metric: next })} aria-label={`${m.label} ${now == null ? "" : fmt(now)}: tocca per vedere ${METRIC[next].label}`}>
      <span className="wm-chart-head">
        <span className="wm-title">{m.label}</span>
        <b>{now == null ? "–" : fmt(now)}</b>
      </span>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="wm-spark" aria-hidden>
        {pts.length > 1 && (
          <>
            <polygon points={`0,${h} ${line} ${w},${h}`} className="wm-area" />
            <line x1="0" x2={w} y1={y(avg)} y2={y(avg)} className="wm-avg" />
            <polyline points={line} className="wm-line" />
          </>
        )}
      </svg>
      {/* solo nelle misure alte (w-mac.css) */}
      <span className="wm-chart-foot">
        {pts.length > 1 ? (
          <>
            <span>min {fmt(lo)}</span>
            <span>media {fmt(avg)}</span>
            <span>max {fmt(hi)}</span>
            <span className="wm-chart-span">ultimi {spanOf(hist[hist.length - 1].t - hist[0].t)}</span>
          </>
        ) : (
          <span>{error && !data ? error : "raccolgo i dati…"}</span>
        )}
      </span>
    </button>
  );
}

const GAUGE: Record<string, string> = { cpu: "CPU", mem: "Memoria", disk: "Disco", battery: "Batteria" };

/** Un valore del Mac in grande; un tocco passa al prossimo. */
export function GaugeWidget(p: WidgetProps) {
  const saved = opt(p, "metric", "cpu");
  const key = saved in GAUGE ? saved : "cpu";
  const { data, error } = useSharedPoll<WithHistory>("/api/mac?history=1", 3000);
  const lastCpu = data?.history?.map((h) => h.cpu).filter((v): v is number => v != null).pop() ?? null;
  const read = (k: string): number | null =>
    !data ? null : k === "mem" ? METRIC.mem.now(data) : k === "disk" ? (data.disk ? Math.round((data.disk.used / data.disk.total) * 100) : null) : k === "battery" ? (data.battery?.percent ?? null) : (data.cpu ?? lastCpu);
  const value = read(key);
  const label = GAUGE[key];
  // il prossimo che questo Mac ha davvero (un Mac fisso non ha la batteria)
  const keys = Object.keys(GAUGE);
  const after = keys.map((_, i) => keys[(keys.indexOf(key) + 1 + i) % keys.length]);
  const next = after.find((k) => read(k) != null) ?? after[0];
  const pct = Math.max(0, Math.min(100, value ?? 0));
  const r = 40;
  const c = 2 * Math.PI * r;
  const tone = key === "battery" ? (pct <= 20 ? " hot" : "") : pct >= 85 ? " hot" : pct >= 60 ? " warm" : "";
  return (
    <button className="dk-card wm-gauge" onClick={() => p.setOptions({ metric: next })} aria-label={`${label} ${value ?? "–"}%: tocca per vedere ${GAUGE[next]}`}>
      {/* tre quarti di cerchio: il nome sta nell'apertura in basso */}
      <svg viewBox="5 5 90 90" className={`gl-ring${tone}`} aria-hidden>
        <circle cx="50" cy="50" r={r} className="gl-ring-bg" strokeDasharray={`${c * 0.75} ${c}`} transform="rotate(135 50 50)" />
        {pct > 0 && <circle cx="50" cy="50" r={r} className="gl-ring-fg" strokeDasharray={`${(pct / 100) * c * 0.75} ${c}`} transform="rotate(135 50 50)" />}
        <text x="50" y="57" textAnchor="middle" className="wm-gauge-n">
          {value == null ? (data || error ? "–" : "…") : `${value}%`}
        </text>
        <text x="50" y="88" textAnchor="middle" className="wm-gauge-l">
          {label}
        </text>
      </svg>
    </button>
  );
}

export function DiskWidget() {
  const { data, error } = useSharedPoll<WithHistory>("/api/mac?history=1", 3000);
  const rows: [string, { used: number; total: number } | null | undefined][] = [
    ["Disco", data?.disk],
    ["Memoria", data?.mem],
  ];
  if (!data) return <div className="dk-card wd-wait">{error ?? "Chiedo al Mac…"}</div>;
  return (
    <div className="dk-card wm-disk">
      {rows.map(([k, v]) => {
        const pct = v ? (v.used / v.total) * 100 : 0;
        return (
          <span key={k} className="wm-disk-row">
            <span className="wm-disk-k">
              <b>{k}</b>
              <small>{v ? `${gbIt(v.used)} di ${gbIt(v.total)} GB · liberi ${gbIt(v.total - v.used)} GB` : "…"}</small>
              {v && <em>{Math.round(pct)}%</em>}
            </span>
            <i className={`gl-bar${pct >= 90 ? " hot" : pct >= 75 ? " warm" : ""}`}>
              <i style={{ width: `${pct}%` }} />
            </i>
          </span>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ tutte le app

/** L'icona, con l'iniziale al suo posto finché non arriva (la prima volta il Mac ci mette un po' a prepararle). */
function AppIcon({ a }: { a: MacApp }) {
  const [ok, setOk] = useState(false);
  return (
    <span className={`wm-app-ic${ok ? " ok" : ""}`}>
      {!ok && <i>{a.name.trim().charAt(0).toUpperCase()}</i>}
      <img src={appIconUrl(a.bundleId)} alt="" loading="lazy" onLoad={() => setOk(true)} />
    </span>
  );
}

let appsCache: MacApp[] | null = null;
export function AppsWidget(p: WidgetProps) {
  const toast = useToast();
  const [apps, setApps] = useState<MacApp[] | null>(appsCache);
  const [failed, setFailed] = useState("");
  // l'app toccata: "apro…" finché il Mac risponde, poi la spunta (l'iPad non vibra: si deve vedere)
  const [opening, setOpening] = useState<{ id: string; done: boolean } | null>(null);
  const only = opt(p, "only", "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const load = () => {
    setFailed("");
    deckApi.apps().then((a) => setApps((appsCache = a)), (e) => setFailed(errText(e)));
  };
  useEffect(() => {
    if (!appsCache) load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => (apps ?? []).filter((a) => !only.length || only.some((o) => a.name.toLowerCase().includes(o))), [apps, only.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = (a: MacApp) => {
    navigator.vibrate?.(10);
    setOpening({ id: a.bundleId, done: false });
    const end = (ms: number) => setTimeout(() => setOpening((o) => (o?.id === a.bundleId ? null : o)), ms);
    void post("/api/deck/open", { bundleId: a.bundleId }).then(
      () => (setOpening((o) => (o?.id === a.bundleId ? { id: a.bundleId, done: true } : o)), end(1200)),
      (e) => (toast(`${a.name}: ${errText(e)}`, true), end(0)),
    );
  };
  if (!apps)
    return failed ? (
      <button className="dk-card wd-wait" onClick={load}>
        <Icon name="refresh" size={18} />
        {failed}: tocca per riprovare
      </button>
    ) : (
      <div className="dk-card wd-wait">Chiedo al Mac le app…</div>
    );
  return (
    <div className="dk-card wm-apps">
      {!shown.length && <span className="dk-muted">Nessuna app si chiama così: controlla i nomi in Modifica.</span>}
      <div className="wm-apps-grid">
        {shown.map((a) => {
          const st = opening?.id === a.bundleId ? (opening.done ? " opened" : " opening") : "";
          return (
            <button key={a.bundleId} className={`wm-app${st}`} onClick={() => open(a)} aria-label={`Apri ${a.name} sul Mac`}>
              <AppIcon a={a} />
              <span className="wm-app-name">{st === " opening" ? "Apro…" : st ? "Aperta" : a.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ in onda

type Privacy = { mic: { id: string; name: string }[]; camera: string[] };
export function OnAirWidget(p: WidgetProps) {
  const { data, error } = useSharedPoll<Privacy>("/api/mac/privacy", 2000);
  const mic = data?.mic ?? [];
  const cam = data?.camera ?? [];
  const live = mic.length > 0 || cam.length > 0;
  const text = opt(p, "text", "IN ONDA");
  return (
    <div className={`dk-card wm-onair${live ? " live" : ""}`}>
      {/* senza risposta non si dice "Libero": potrebbe non essere vero */}
      <b>{live ? text : data ? "Libero" : error ? "Non so" : "…"}</b>
      <small>
        {error && !data
          ? error
          : live
            ? [mic.length ? `🎙 ${mic.map((m) => m.name).join(", ")}` : "", cam.length ? `📷 ${cam.join(", ")}` : ""].filter(Boolean).join(" · ")
            : data
              ? "microfono e videocamera spenti"
              : ""}
      </small>
    </div>
  );
}

// ------------------------------------------------------------------ luminosità

export function BrightnessWidget() {
  const toast = useToast();
  const { data, error, refresh } = useSharedPoll<{ value: number }>("/api/mac/brightness", 10_000);
  const [local, setLocal] = useState<number | null>(null);
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const value = local ?? data?.value ?? 0;
  // lo schermo segue il dito, al massimo 6 volte al secondo; al rilascio parte sempre il valore finale
  const push = (v: number, final = false) => {
    clearTimeout(timer.current);
    const go = () => {
      last.current = Date.now();
      void post<{ value: number }>("/api/mac/brightness", { value: v }).then(
        () => final && (refresh(), setTimeout(() => setLocal(null), 400)),
        (e) => final && (toast(errText(e), true), setLocal(null)),
      );
    };
    if (final || Date.now() - last.current > 160) go();
    else timer.current = setTimeout(go, 160);
  };
  return (
    <div className="dk-card wm-bright">
      <span className="wm-chart-head">
        <span className="wm-title">
          <Icon name="sun" size={14} /> Luminosità del Mac
        </span>
        <b>{data || local != null ? `${value}%` : "…"}</b>
      </span>
      {error && !data ? (
        <small className="wm-foot">{error}</small>
      ) : (
        <div className="mu-volume">
          <input
            type="range"
            min={0}
            max={100}
            value={value}
            disabled={!data}
            style={{ "--p": `${value}%` } as CSSProperties}
            onChange={(e) => {
              const v = Number(e.target.value);
              setLocal(v);
              push(v);
            }}
            onPointerUp={(e) => push(Number((e.target as HTMLInputElement).value), true)}
            onKeyUp={(e) => push(Number((e.target as HTMLInputElement).value), true)}
            aria-label="Luminosità del Mac"
          />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ processi

type Proc = { pid: number; name: string; cpu: number; mem: number; mine: boolean };
export function ProcsWidget(p: WidgetProps) {
  const toast = useToast();
  const by = opt(p, "by", "cpu") === "mem" ? "mem" : "cpu";
  const { data, error, refresh } = useSharedPoll<Proc[]>(`/api/mac/procs?by=${by}&n=25`, 3000);
  const [armed, setArmed] = useState<number | null>(null);
  // l'elenco si riordina ogni 3 secondi: mentre lo tocchi, o con un ✕ da confermare, resta fermo sotto il dito
  const [still, setStill] = useState<Proc[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hold = (ms: number) => {
    setStill((s) => s ?? data);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => (setStill(null), setArmed(null)), ms);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  // chiudere: primo tocco arma, secondo entro 3 s chiude (solo i tuoi processi)
  const kill = (x: Proc) => {
    if (armed !== x.pid) {
      setArmed(x.pid);
      hold(3000);
      return;
    }
    hold(0);
    void post<{ name: string }>("/api/mac/procs/kill", { pid: x.pid }).then(
      (r) => (toast(`${r.name ?? x.name} chiuso`), refresh()),
      (e) => toast(errText(e), true),
    );
  };
  const rows = still ?? data;
  return (
    <div className="dk-card wm-procs">
      <button
        className="wm-chart-head wm-procs-by"
        onClick={() => {
          hold(0);
          p.setOptions({ by: by === "mem" ? "cpu" : "mem" });
        }}
        aria-label={`Ordinati per ${by === "mem" ? "memoria" : "CPU"}: tocca per ${by === "mem" ? "CPU" : "memoria"}`}
      >
        <span className="wm-title">Processi</span>
        <span className="wm-seg" aria-hidden>
          <i className={by === "cpu" ? "on" : ""}>CPU</i>
          <i className={by === "mem" ? "on" : ""}>Memoria</i>
        </span>
      </button>
      <div className="wm-proc-list" onPointerDown={() => armed == null && hold(2500)} onScroll={() => armed == null && still && hold(1500)}>
        {!rows && <span className="dk-muted">{error ?? "Chiedo al Mac…"}</span>}
        {(rows ?? []).map((x) => (
          <span key={x.pid} className="wm-proc">
            <span className="wm-proc-name">{x.name}</span>
            <span className="wm-proc-v">{by === "mem" ? `${gbIt(x.mem)} G` : `${x.cpu.toFixed(0)}%`}</span>
            {x.mine ? (
              <button className={`wm-kill${armed === x.pid ? " armed" : ""}`} onClick={() => kill(x)} aria-label={armed === x.pid ? `Conferma: chiudi ${x.name}` : `Chiudi ${x.name}`}>
                {armed === x.pid ? "Chiudi?" : <Icon name="close" size={14} />}
              </button>
            ) : (
              <i className="wm-kill-none" aria-hidden />
            )}
          </span>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ testi sincronizzati

type Lyrics = { synced: { t: number; line: string }[] | null; plain: string | null; error?: string };
/** dopo un tuo scorrimento, quanto si aspetta prima di tornare a seguire la canzone */
const FOLLOW_MS = 6000;

export function LyricsWidget() {
  const { media: m } = useAudio();
  const [ly, setLy] = useState<Lyrics | null>(null);
  const [again, setAgain] = useState(0);
  const key = m?.title ? `${m.artist ?? ""}\u0000${m.title}` : "";
  useEffect(() => {
    setLy(null);
    if (!m?.title) return;
    const q = new URLSearchParams({ title: m.title, artist: m.artist ?? "", album: m.album ?? "", duration: String(Math.round(m.duration ?? 0)) });
    let live = true;
    fetch(`/api/mac/lyrics?${q}`)
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as Lyrics;
        if (!r.ok) throw new Error(d.error ?? `l'hub ha risposto ${r.status}`);
        return d;
      })
      .then((d: Lyrics) => live && setLy(d))
      .catch((e) => live && setLy({ synced: null, plain: null, error: errText(e) }));
    return () => {
      live = false;
    };
  }, [key, again]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!m?.title) return <div className="dk-card wd-wait">Testi: fai partire una canzone sul Mac</div>;
  if (!ly) return <div className="dk-card wd-wait">Cerco il testo di "{m.title}"…</div>;
  if (ly.synced?.length) return <Karaoke key={key} lines={ly.synced} m={m} />;
  // senza i tempi non si può seguire: si scorre a mano
  if (ly.plain)
    return (
      <div key={key} className="dk-card wm-ly">
        <div className="wm-ly-plain">{ly.plain}</div>
      </div>
    );
  // non averlo trovato e non averlo potuto cercare sono due cose diverse
  if (ly.error)
    return (
      <button className="dk-card wd-wait" onClick={() => setAgain((n) => n + 1)}>
        <Icon name="refresh" size={18} />
        {ly.error}: tocca per riprovare
      </button>
    );
  return (
    <div className="dk-card wd-wait">
      Nessun testo per "{m.title}"
      <button className="chip" onClick={() => void audio.command("toggle")}>
        {m.playing ? "Pausa" : "Play"}
      </button>
    </div>
  );
}

/** Il testo intero: la riga che si canta sta al centro. Scorrendo a mano si ferma, poi riprende a seguire. */
function Karaoke({ lines, m }: { lines: { t: number; line: string }[]; m: Media }) {
  const toast = useToast();
  const [, tick] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const touched = useRef(0); // l'ultima volta che l'hai scorso tu
  const shown = useRef(-2); // la riga già portata al centro
  const now = elapsedNow(m) ?? 0;
  // l'ultima riga già cominciata (con un decimo di anticipo, che sullo schermo sembra giusto)
  let i = -1;
  while (i + 1 < lines.length && lines[i + 1].t <= now + 0.1) i++;

  // ci si sveglia quando comincia la riga dopo, non ogni tot: la riga cambia a tempo
  const next = lines[i + 1]?.t;
  useEffect(() => {
    if (!m.playing || next == null) return;
    const t = setTimeout(() => tick((x) => x + 1), Math.max(60, ((next - 0.1 - (elapsedNow(m) ?? 0)) / (m.rate || 1)) * 1000 + 20));
    return () => clearTimeout(t);
  });

  const follow = () => {
    const el = box.current;
    const row = el?.children[Math.max(0, i)] as HTMLElement | undefined;
    if (!el || !row) return;
    const first = shown.current === -2;
    shown.current = i;
    el.scrollTo({ top: row.offsetTop - (el.clientHeight - row.offsetHeight) / 2, behavior: first ? "auto" : "smooth" });
  };
  const followRef = useRef(follow);
  followRef.current = follow;
  useEffect(() => {
    if (Date.now() - touched.current >= FOLLOW_MS) followRef.current();
  }, [i]);
  // cambiando misura (telefono girato, barra spostata) la riga torna al centro
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => ((shown.current = -2), followRef.current()));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const back = useRef<ReturnType<typeof setTimeout>>(undefined);
  const playing = useRef(m.playing);
  playing.current = m.playing;
  useEffect(() => () => clearTimeout(back.current), []);
  const hand = () => {
    touched.current = Date.now();
    clearTimeout(back.current);
    // in pausa no: stai leggendo con calma
    back.current = setTimeout(() => playing.current && followRef.current(), FOLLOW_MS);
  };
  const seek = (t: number) => {
    clearTimeout(back.current);
    touched.current = 0;
    void audio.command("seek", t).catch((e) => toast(errText(e), true));
  };
  return (
    <div className="dk-card wm-ly">
      <div ref={box} className="wm-ly-list" onTouchMove={hand} onWheel={hand}>
        {lines.map((l, k) => {
          const cls = `wm-ly-row${k === i ? " now" : k < i ? " past" : ""}`;
          return m.canSeek ? (
            <button key={k} className={cls} onClick={() => seek(l.t)} aria-current={k === i || undefined}>
              {l.line || "♪"}
            </button>
          ) : (
            <span key={k} className={cls}>
              {l.line || "♪"}
            </span>
          );
        })}
      </div>
    </div>
  );
}
