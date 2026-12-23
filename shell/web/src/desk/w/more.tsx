// Widget aggiunti dopo il catalogo: webhook (valore, notifiche), sviluppo
// (GitHub, Docker), notizie e mercati (Hacker News, feed, cambi, cripto), agenda (prossimo impegno, mese).
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Icon } from "../../icons";
import { PromptSheet, useToast } from "../../ui";
import { addDays, addMonths, dayOf, firstOfMonth, minutesBetween, mondayOf, nowLocal, occurrences, relDay, timeOf, today, type Occurrence } from "../../agenda/core";
import { useAgenda } from "../../agenda/store";
import { KIND_ICON } from "../../agenda/rows";
import { span, usePublicJson, useSharedPoll } from "../glance";
import { clearNotes, usePush } from "../pushStore";
import { opt, type WidgetProps } from "../widgets";
import { AgendaSheet, openOcc, useAgendaSync, type OpenItem } from "./agendaBits";
import { Old, PubWait } from "./pub";
import "../../styles/w-agenda.css";

const errText = (e: unknown) => (e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message);
async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(d.error ?? `l'hub ha risposto ${r.status}`);
  return d;
}
const ago = (t: number) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? "ora" : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} g`;
};
/** Apre un link sul Mac (PR, articolo): sul telefono la pagina giusta è quella grande. */
function useOpenOnMac() {
  const toast = useToast();
  return (url: string) => void post("/api/dev/open", { url }).then(() => toast("Aperto sul Mac"), (e) => toast(errText(e), true));
}

/** Due tocchi per le cose che non si annullano: il primo arma, il secondo entro 3 secondi esegue. */
function useTwoTaps() {
  const [armed, setArmed] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const tap = (id: string, run: () => void) => {
    clearTimeout(timer.current);
    if (armed === id) {
      setArmed(null);
      return run();
    }
    setArmed(id);
    timer.current = setTimeout(() => setArmed(null), 3000);
  };
  return { armed, tap };
}

// ------------------------------------------------------------------ webhook

export function ValueWidget(p: WidgetProps) {
  const key = opt(p, "key", "");
  const { values } = usePush();
  const [asking, setAsking] = useState(false);
  const toast = useToast();
  const v = key ? values[key] : undefined;
  if (!key)
    return (
      <>
        <button className="dk-card wd-wait" onClick={() => setAsking(true)}>
          <Icon name="zap" size={18} />
          Tocca e scegli la chiave del valore
        </button>
        {asking && (
          <PromptSheet
            title="Chiave del valore (lettere, numeri, . _ -)"
            confirm="Usa questa"
            onClose={() => setAsking(false)}
            onSubmit={(k) => (/^[\w.-]{1,40}$/.test(k) ? p.setOptions({ key: k, label: opt(p, "label", "") || k }) : toast("Solo lettere, numeri, punto, trattino e _", true))}
          />
        )}
      </>
    );
  const label = opt(p, "label", "") || key;
  if (!v)
    return (
      <div className="dk-card wx-value none">
        <span className="wm-title">{label}</span>
        <span className="wx-wait">In attesa del primo valore</span>
        <code>
          curl -d 42 localhost:8787/api/push/{key}
        </code>
      </div>
    );
  const unit = opt(p, "unit", "");
  // il testo prende tutto il posto che c'è: più è lungo, più è piccolo; oltre le 14 lettere va a capo
  const len = v.value.length + (unit ? unit.length * 0.5 + 0.5 : 0);
  return (
    <div className={`dk-card wx-value${len > 14 ? " long" : ""}`} style={{ "--len": Math.max(3, len), ...(v.color ? { "--vc": v.color } : {}) } as CSSProperties}>
      <span className="wm-title">{label}</span>
      <b>
        {v.value}
        {unit && <small> {unit}</small>}
      </b>
      <small className="wx-sub">{`${v.sub ? `${v.sub} · ` : ""}${ago(v.at)}`}</small>
    </div>
  );
}

const LEVEL_ICON = { info: "spark", ok: "check", warn: "zap", err: "close" } as const;
/** La casella delle notifiche: un tocco apre il testo intero, ✕ ne toglie una, il cestino (due tocchi) le toglie tutte. */
export function NotesWidget(_: WidgetProps) {
  const toast = useToast();
  const { notes, online } = usePush();
  const [open, setOpen] = useState<string | null>(null);
  const { armed, tap } = useTwoTaps();
  const clear = (id?: string) => void clearNotes(id).catch((e) => toast(errText(e), true));
  return (
    <div className="dk-card wx-notes">
      <div className="dk-card-head wx-head">
        <Icon name="open" size={16} />
        <b>Notifiche</b>
        <span className="dk-card-more">{notes.length || ""}</span>
        {notes.length > 0 && (
          <button className={`wx-tool${armed === "all" ? " armed" : ""}`} onClick={() => tap("all", () => clear())} aria-label={armed === "all" ? "Conferma: toglile tutte" : "Toglile tutte"}>
            {armed === "all" ? "Tutte?" : "Svuota"}
          </button>
        )}
      </div>
      {!notes.length ? (
        <div className="wx-none">
          <Icon name="open" size={26} />
          <b>{online ? "Nessuna notifica" : "Collego al Mac…"}</b>
          <small>Qui arrivano gli avvisi dei tuoi script e della CI: una build finita, un errore, un backup.</small>
          <code>curl -d 'Build finita' localhost:8787/api/notify</code>
        </div>
      ) : (
        <div className="wc-list">
          {notes.map((n) => (
            <div key={n.id} className={`wx-note lv-${n.level}${open === n.id ? " open" : ""}`}>
              <button className="wx-note-open" onClick={() => setOpen((o) => (o === n.id ? null : n.id))} aria-expanded={open === n.id}>
                <Icon name={LEVEL_ICON[n.level]} size={14} />
                <span className="wx-note-text">
                  {n.title && <b>{n.title}</b>}
                  <span>{n.text}</span>
                </span>
                <small>{ago(n.at)}</small>
              </button>
              <button className="wx-x" onClick={() => clear(n.id)} aria-label={`Togli la notifica ${n.title || n.text.slice(0, 40)}`}>
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ GitHub e Docker

type PR = { repo: string; number: number; title: string; url: string; draft: boolean; review: string | null; checks: string | null };
const CHECK: Record<string, [string, string]> = { SUCCESS: ["✓", "ok"], FAILURE: ["✗", "err"], ERROR: ["✗", "err"], PENDING: ["●", "warn"], EXPECTED: ["●", "warn"] };

export function GitHubWidget() {
  const toast = useToast();
  const { data, error, refresh } = useSharedPoll<{ user: string; review: PR[]; mine: PR[]; at?: number }>("/api/dev/github", 120_000);
  const openOnMac = useOpenOnMac();
  const [busy, setBusy] = useState(false);
  // l'hub tiene la risposta per due minuti: force=1 la chiede di nuovo a GitHub
  const reload = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch("/api/dev/github?force=1");
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `l'hub ha risposto ${r.status}`);
      refresh();
    } catch (e) {
      toast(errText(e), true);
    } finally {
      setBusy(false);
    }
  };
  const row = (pr: PR) => {
    const [mark, tone] = CHECK[pr.checks ?? ""] ?? ["–", ""];
    return (
      <button key={pr.url} className="wx-pr" onClick={() => openOnMac(pr.url)}>
        <span className={`wx-check ${tone}`}>{mark}</span>
        <span className="wx-pr-text">
          <span className="wx-pr-title">{pr.title}</span>
          <small>
            {pr.repo.split("/").pop()}#{pr.number}
            {pr.draft && " · bozza"}
            {pr.review === "APPROVED" && <em className="ok"> · approvata</em>}
            {pr.review === "CHANGES_REQUESTED" && <em className="err"> · chiede modifiche</em>}
          </small>
        </span>
      </button>
    );
  };
  return (
    <div className="dk-card wx-gh">
      <div className="wx-head">
        <button className="dk-card-head wx-head-open" onClick={() => openOnMac("https://github.com/pulls")} aria-label="Apri le pull request sul Mac">
          <Icon name="branch" size={16} />
          <b>GitHub</b>
          <span className="dk-card-more">{data ? `@${data.user}` : ""}</span>
        </button>
        <button className={`wx-x${busy ? " busy" : ""}`} onClick={() => void reload()} aria-label="Aggiorna">
          <Icon name="refresh" size={15} />
        </button>
      </div>
      {!data ? (
        <div className="wx-none">
          <Icon name="branch" size={26} />
          <b>{error ? "GitHub non risponde" : "Chiedo a GitHub…"}</b>
          {error && <small>{error}</small>}
          {error && (
            <button className="chip on" onClick={() => void reload()}>
              Riprova
            </button>
          )}
        </div>
      ) : (
        <div className="wc-list">
          {error && <span className="wx-err">Non aggiornato: {error}</span>}
          <span className="wx-section">Da rivedere{data.review.length ? ` · ${data.review.length}` : ""}</span>
          {data.review.map(row)}
          {!data.review.length && <span className="wx-quiet">Nessuno aspetta una tua review</span>}
          <span className="wx-section">Le tue PR{data.mine.length ? ` · ${data.mine.length}` : ""}</span>
          {data.mine.map(row)}
          {!data.mine.length && <span className="wx-quiet">Nessuna PR aperta</span>}
        </div>
      )}
    </div>
  );
}

type Container = { id: string; name: string; image: string; state: string; status: string; project: string | null };
/**
 * I nomi corti dei container di un progetto: via il nome del progetto ("supabase_db_shop" → "supabase_db",
 * "blog-hub-app-1" → "app") e la prima parola se ce l'hanno quasi tutti ("supabase_db" → "db").
 */
export function shortNames(names: string[], project: string): string[] {
  // fra progetto e nomi i separatori possono cambiare: "affine-local" e "affine_local_db"
  const proj = project.split(/[-_.]/).map((w) => w.replace(/\W/g, "\\$&")).join("[-_.]");
  const own = (n: string) =>
    project
      ? n
          .replace(new RegExp(`^${proj}[-_.]`), "")
          .replace(new RegExp(`[-_.]${proj}$`), "")
          .replace(/[-_]1$/, "")
      : n;
  const cut = names.map(own);
  const heads = cut.map((n) => /^([^_.-]+)[_.-]./.exec(n)?.[1] ?? "");
  const head = heads.find((h) => h && heads.filter((x) => x === h).length > Math.max(2, names.length * 0.6));
  const short = project && head ? cut.map((n, i) => (heads[i] === head ? n.slice(head.length + 1) : n)) : cut;
  return new Set(short).size === names.length ? short : names; // due uguali confonderebbero: si tengono i nomi interi
}
/** "Up 25 minutes (healthy)" → "da 25 min"; "Exited (1) 3 days ago" → "errore 1". Vuoto = niente da dire. */
export function dockerStatus(state: string, status: string): { text: string; bad?: boolean } {
  const unit: Record<string, string> = { second: "s", minute: "min", hour: "h", day: "g", week: "sett.", month: "mesi", year: "anni" };
  const time = (t: string) =>
    /less than a second/i.test(t) ? "un attimo" : t.replace(/^about /i, "").replace(/^(an?|\d+) (second|minute|hour|day|week|month|year)s?$/i, (_, n: string, u: string) => `${/^a/i.test(n) ? 1 : n} ${unit[u.toLowerCase()]}`);
  const up = /^Up (.+?)(?: \((.+)\))?$/.exec(status);
  if (state === "paused") return { text: "in pausa" };
  if (up) {
    const health = up[2] ?? "";
    if (/unhealthy/.test(health)) return { text: "non sta bene", bad: true };
    return { text: /starting/.test(health) ? "si avvia" : `da ${time(up[1])}` };
  }
  if (state === "restarting") return { text: "si riavvia", bad: true };
  const code = Number(/^Exited \((\d+)\)/.exec(status)?.[1] ?? 0);
  // 137 e 143: fermato da fuori (kill, stop); 255: si è spento Docker o il Mac. Non sono errori suoi
  return code && ![137, 143, 255].includes(code) ? { text: `errore ${code}`, bad: true } : { text: state === "created" ? "mai avviato" : "spento" };
}
/** I container per progetto (compose): i gruppi accesi prima e aperti, quelli tutti spenti chiusi; un tocco li apre. */
export function DockerWidget(p: WidgetProps) {
  const toast = useToast();
  const filter = opt(p, "project", "").trim();
  const { data, error, refresh } = useSharedPoll<Container[]>("/api/dev/docker", 5000);
  const { armed, tap } = useTwoTaps();
  const [busy, setBusy] = useState<string[]>([]);
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  const list = (data ?? []).filter((c) => !filter || c.project === filter || c.name.includes(filter));
  // avviare è un tocco; fermare chiede il secondo tocco entro 3 secondi
  const act = (c: Container) => {
    const running = c.state === "running";
    const go = () => {
      setBusy((b) => [...b, c.id]);
      setFlipped((f) => ({ ...f, [c.project ?? ""]: true })); // fermato l'ultimo, il gruppo non si chiude sotto il dito
      void post("/api/dev/docker", { id: c.id, action: running ? "stop" : "start" })
        .then(
          () => (toast(`${c.name}: ${running ? "fermato" : "avviato"}`), refresh()),
          (e) => toast(errText(e), true),
        )
        .finally(() => setBusy((b) => b.filter((x) => x !== c.id)));
    };
    if (running) tap(c.id, go);
    else go();
  };
  const isUp = (c: Container) => c.state === "running";
  const up = list.filter(isUp).length;
  const groups = useMemo(() => {
    const m = new Map<string, Container[]>();
    for (const c of list) m.set(c.project ?? "", [...(m.get(c.project ?? "") ?? []), c]);
    return [...m.entries()]
      .map(([name, cs]) => ({ name, cs, up: cs.filter(isUp).length, names: shortNames(cs.map((c) => c.name), name) }))
      .sort((a, b) => (b.up ? 1 : 0) - (a.up ? 1 : 0) || (a.name ? 0 : 1) - (b.name ? 0 : 1) || a.name.localeCompare(b.name));
  }, [data, filter]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="dk-card wx-docker">
      <div className="dk-card-head wx-head">
        <Icon name="layers" size={16} />
        <b>Docker</b>
        <span className="dk-card-more">{list.length > 0 && !error ? `${up} accesi su ${list.length}` : ""}</span>
      </div>
      {!list.length ? (
        <div className="wx-none">
          <Icon name="layers" size={26} />
          <b>{error ?? (!data ? "Chiedo a Docker…" : filter ? `Niente che si chiami "${filter}"` : "Nessun container")}</b>
          {error && <small>Appena Docker è acceso sul Mac i container compaiono da soli.</small>}
        </div>
      ) : (
        <div className="wc-list">
          {error && <span className="wx-err">Non aggiornato: {error}</span>}
          {groups.map((g) => {
            const open = groups.length === 1 || (flipped[g.name] ?? g.up > 0);
            return (
              <div key={g.name} className="wx-group">
                {groups.length > 1 && (
                  <button className={`wx-group-head${open ? " open" : ""}`} onClick={() => setFlipped((f) => ({ ...f, [g.name]: !open }))} aria-expanded={open}>
                    <Icon name="right" size={13} />
                    <b>{g.name || "Senza progetto"}</b>
                    <small className={g.up ? "up" : ""}>
                      {g.up}/{g.cs.length}
                    </small>
                  </button>
                )}
                {open &&
                  g.cs.map((c, i) => {
                    const st = dockerStatus(c.state, c.status);
                    return (
                      <div key={c.id} className="wm-proc">
                        <i className={`wx-dot ${st.bad ? "bad" : c.state}`} />
                        <span className="wm-proc-name">{g.names[i]}</span>
                        <small className={`wx-state${st.bad ? " bad" : ""}`}>{armed === c.id ? "fermo?" : st.text}</small>
                        <button className={`wx-x${armed === c.id ? " armed" : ""}`} disabled={busy.includes(c.id)} onClick={() => act(c)} aria-label={isUp(c) ? (armed === c.id ? `Conferma: ferma ${c.name}` : `Ferma ${c.name}`) : `Avvia ${c.name}`}>
                          {busy.includes(c.id) ? <i className="td-spin" /> : isUp(c) ? <i className="wx-stop" /> : <Icon name="play" size={13} className="fill" />}
                        </button>
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ notizie e mercati

const HN = "https://hacker-news.firebaseio.com/v0";
type HnItem = { id: number; title: string; url?: string; score: number; descendants?: number };
export function HackerNewsWidget(_: WidgetProps) {
  const { data: ids, at, error, loading, retry } = usePublicJson<number[]>(`${HN}/topstories.json`, 15 * 60_000);
  const openOnMac = useOpenOnMac();
  if (!ids) return <PubWait what="Hacker News" error={error} loading={loading} retry={retry} />;
  return (
    <div className="dk-card wx-hn">
      <span className="dk-card-head">
        <b>Hacker News</b>
        <span className="dk-card-more">
          <Old at={at} error={error} />
        </span>
      </span>
      <div className="wc-list">
        {ids.slice(0, 20).map((id) => (
          <HnRow key={id} id={id} open={openOnMac} />
        ))}
      </div>
    </div>
  );
}
function HnRow({ id, open }: { id: number; open: (u: string) => void }) {
  const { data, at, error, loading, retry } = usePublicJson<HnItem>(`${HN}/item/${id}.json`, 60 * 60_000);
  if (!data)
    return at ? null : ( // risposta vuota: storia tolta
      <button className="wx-news muted" onClick={retry}>
        <span>{error && !loading ? `Non caricata (${error}): riprova` : "…"}</span>
        <small>&nbsp;</small>
      </button>
    );
  return (
    <button className="wx-news" onClick={() => open(data.url ?? `https://news.ycombinator.com/item?id=${id}`)}>
      <span>{data.title}</span>
      <small>
        {data.score} punti · {data.descendants ?? 0} commenti
        {data.url ? ` · ${data.url.split("/")[2]?.replace(/^www\./, "")}` : ""}
      </small>
    </button>
  );
}

/** error: il feed non ha risposto o non è un feed (hub/devtools.ts), al posto delle sue notizie */
type FeedItem = { title: string; link: string; at: number | null; source: string; error?: string };
export function FeedsWidget(p: WidgetProps) {
  const urls = opt(p, "urls", "")
    .split(/[\s,]+/)
    .filter((u) => /^https?:\/\//.test(u));
  const q = urls.map((u) => `url=${encodeURIComponent(u)}`).join("&");
  const { data, error, refresh } = useSharedPoll<FeedItem[]>(urls.length ? `/api/dev/feeds?${q}` : null, 15 * 60_000);
  const [asking, setAsking] = useState(false);
  const toast = useToast();
  const openOnMac = useOpenOnMac();
  const add = (text: string) => {
    const u = /^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`;
    if (!/^https?:\/\/[^\s/]+\.[^\s/]+\S*$/i.test(u)) return toast("Non è un indirizzo: serve quello del feed, tipo https://sito.it/rss.xml", true);
    if (urls.includes(u)) return toast("Quel feed c'è già");
    p.setOptions({ urls: [...urls, u].join("\n") });
  };
  const sheet = asking && (
    <PromptSheet title="Indirizzo del feed RSS o Atom" confirm="Aggiungi" onClose={() => setAsking(false)} onSubmit={add} />
  );
  if (!urls.length)
    return (
      <>
        <button className="dk-card wd-wait" onClick={() => setAsking(true)}>
          <Icon name="globe" size={18} />
          Tocca e incolla l'indirizzo di un feed RSS
        </button>
        {sheet}
      </>
    );
  if (!data) return <PubWait what={opt(p, "title", "") || "Notizie"} error={error} loading={false} retry={refresh} />;
  const bad = data.filter((x) => x.error);
  const news = data.filter((x) => !x.error);
  return (
    <div className="dk-card wx-hn">
      <span className="dk-card-head">
        <b>{opt(p, "title", "") || "Notizie"}</b>
        <span className="dk-card-more">{error ?? ""}</span>
        <button className="wc-add" onClick={() => setAsking(true)} aria-label="Aggiungi un feed">
          <Icon name="plus" size={16} />
        </button>
      </span>
      <div className="wc-list">
        {bad.map((x) => (
          <span key={x.source} className="wx-feed-bad">
            {x.source}: {x.error}
          </span>
        ))}
        {!news.length && !bad.length && <span className="dk-muted">Nessuna notizia: controlla gli indirizzi dei feed in Modifica.</span>}
        {news.map((it, i) => (
          <button key={`${it.link || it.title}${i}`} className="wx-news" onClick={() => it.link && openOnMac(it.link)}>
            <span>{it.title}</span>
            <small>
              {it.source}
              {it.at ? ` · ${ago(it.at)}` : ""}
            </small>
          </button>
        ))}
      </div>
      {sheet}
    </div>
  );
}

const currencyName = (c: string) => {
  try {
    return new Intl.DisplayNames("it", { type: "currency", fallback: "none" }).of(c) ?? "";
  } catch {
    return "";
  }
};
export function RatesWidget(p: WidgetProps) {
  const asked = opt(p, "base", "EUR").trim().toUpperCase();
  const base = /^[A-Z]{3}$/.test(asked) ? asked : "EUR";
  const to = [
    ...new Set(
      opt(p, "to", "USD, GBP, CHF, JPY")
        .split(/[\s,]+/)
        .map((s) => s.toUpperCase())
        .filter((s) => /^[A-Z]{3}$/.test(s) && s !== base),
    ),
  ];
  const { data, at, error, loading, retry } = usePublicJson<{ date: string; rates: Record<string, number> }>(to.length ? `https://api.frankfurter.dev/v1/latest?base=${base}&symbols=${to.join(",")}` : null, 60 * 60_000);
  if (!to.length) return <div className="dk-card wd-wait">Cambi: scrivi le valute in Modifica</div>;
  if (!data) return <PubWait what={`Cambi · ${base}`} error={error} loading={loading} retry={retry} />;
  return (
    <div className="dk-card wx-rates">
      <span className="wm-title">
        1 {base} · BCE {new Date(data.date).toLocaleDateString("it-IT", { day: "numeric", month: "short" })} <Old at={at} error={error} />
      </span>
      <div className={`wx-rate-list${to.length === 4 && p.item.w === 2 ? " four" : ""}`}>
        {to.map((c) => (
          <span key={c} className="wx-rate">
            <small>
              {c} <i>{currencyName(c)}</i>
            </small>
            {data.rates[c] != null ? <b>{data.rates[c].toLocaleString("it-IT", { maximumFractionDigits: data.rates[c] >= 20 ? 2 : 4 })}</b> : <em>la BCE non la dà</em>}
          </span>
        ))}
      </div>
    </div>
  );
}

type Coin = { eur?: number; eur_24h_change?: number };
/** Chi scrive il simbolo intende la moneta: CoinGecko vuole l'id. */
const COIN_ID: Record<string, string> = { btc: "bitcoin", eth: "ethereum", sol: "solana", ada: "cardano", xrp: "ripple", doge: "dogecoin", dot: "polkadot", bnb: "binancecoin", ltc: "litecoin", usdt: "tether", usdc: "usd-coin", link: "chainlink", avax: "avalanche-2" };
const euro = (v: number) => v.toLocaleString("it-IT", { useGrouping: true, ...(v < 0.1 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: v >= 1000 ? 0 : v >= 10 ? 2 : 3 }) });
export function CryptoWidget(p: WidgetProps) {
  const coins = [
    ...new Set(
      opt(p, "coins", "bitcoin, ethereum, solana")
        .split(/[\s,]+/)
        .map((s) => COIN_ID[s.toLowerCase()] ?? s.toLowerCase())
        .filter((s) => /^[a-z0-9-]+$/.test(s)),
    ),
  ];
  const { data, at, error, loading, retry } = usePublicJson<Record<string, Coin>>(coins.length ? `https://api.coingecko.com/api/v3/simple/price?ids=${coins.join(",")}&vs_currencies=eur&include_24hr_change=true` : null, 10 * 60_000);
  if (!coins.length) return <div className="dk-card wd-wait">Cripto: scrivi le monete in Modifica</div>;
  if (!data) return <PubWait what="Cripto" error={error} loading={loading} retry={retry} />;
  return (
    <div className="dk-card wx-rates wx-crypto">
      <span className="wm-title">
        Cripto · € e 24 ore <Old at={at} error={error} />
      </span>
      <div className="wx-rate-list">
        {coins.map((c) => {
          const v = data[c];
          const ch = v?.eur_24h_change;
          return (
            <span key={c} className="wx-rate">
              <small>{c.replace(/-/g, " ")}</small>
              {v?.eur != null ? <b>{euro(v.eur)}</b> : <em>non la trovo</em>}
              {ch != null && <em className={ch >= 0 ? "ok" : "err"}>{`${ch >= 0 ? "+" : ""}${ch.toFixed(1).replace(".", ",")}%`}</em>}
            </span>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ agenda

/** Quanto manca a un impegno, in parole. */
function whenText(o: Occurrence, now: string): string {
  if (o.start <= now) return o.end > o.start ? `adesso · fino alle ${timeOf(o.end)}` : "adesso";
  const min = minutesBetween(now, o.start);
  if (min < 60) return `tra ${min} min`;
  const day = dayOf(now);
  if (dayOf(o.start) === day) return `tra ${span(min * 60_000)} · alle ${timeOf(o.start)}`;
  const rel = relDay(dayOf(o.start), day);
  return `${rel === "domani" ? rel : new Date(`${dayOf(o.start)}T12:00`).toLocaleDateString("it-IT", { weekday: "long" })} alle ${timeOf(o.start)}`;
}

/** Il prossimo impegno con l'ora, grande, e quanto manca; nel riquadro alto anche quelli dopo. Un tocco lo apre. */
export function NextUpWidget(p: WidgetProps) {
  const { items, version } = useAgenda();
  const [sheet, setSheet] = useState<OpenItem | null>(null);
  const openOnMac = useOpenOnMac();
  useAgendaSync();
  const now = nowLocal(); // si ridisegna ogni 10 secondi (p.now della griglia): il conto va avanti da solo
  const day = dayOf(now);
  const coming = useMemo(() => occurrences([...items.values()], day, addDays(day, 8)).filter((o) => !o.allDay && o.kind !== "task" && o.kind !== "note" && o.end > now), [items, version, day, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const next = coming[0];
  const sheetEl = sheet && <AgendaSheet open={sheet} onClose={() => setSheet(null)} />;
  if (!next)
    return (
      <>
        <button className="dk-card wx-none" onClick={() => setSheet({ kind: "event", day })}>
          <Icon name="calendar" size={24} />
          <b>Settimana libera</b>
          <small>Tocca per aggiungere un impegno</small>
        </button>
        {sheetEl}
      </>
    );
  const soon = next.start <= now || minutesBetween(now, next.start) < 15;
  return (
    <div className={`dk-card wx-next${soon ? " soon" : ""}`}>
      <button className="wx-next-main" onClick={() => setSheet(openOcc(next, day))}>
        <span className="wm-title">
          <Icon name={KIND_ICON[next.kind]} size={13} /> {next.start <= now ? "In corso" : "Prossimo"}
        </span>
        <b>{next.title}</b>
        <small>
          {whenText(next, now)}
          {next.place ? ` · ${next.place}` : ""}
        </small>
      </button>
      {next.link && soon && (
        <button className="chip on" onClick={() => openOnMac(next.link!)}>
          <Icon name="external" size={13} /> Entra dal Mac
        </button>
      )}
      {p.item.h >= 2 && coming.length > 1 && (
        <div className="wc-list wx-after">
          {coming.slice(1, 12).map((o) => (
            <button key={`${o.id}:${o.key}`} className="wx-occ" onClick={() => setSheet(openOcc(o, day))}>
              <small>{dayOf(o.start) === day ? timeOf(o.start) : `${new Date(`${dayOf(o.start)}T12:00`).toLocaleDateString("it-IT", { weekday: "short" })} ${timeOf(o.start)}`}</small>
              <span>{o.title}</span>
            </button>
          ))}
        </div>
      )}
      {sheetEl}
    </div>
  );
}

/** I giorni toccati da un impegno (uno di più giorni li segna tutti), al più quelli della griglia. */
function daysOf(o: Occurrence): string[] {
  const from = dayOf(o.start);
  let to = dayOf(o.end);
  if (!o.allDay && to > from && timeOf(o.end) === "00:00") to = addDays(to, -1); // finisce a mezzanotte
  const out = [from];
  while (out[out.length - 1] < to && out.length < 42) out.push(addDays(out[out.length - 1], 1));
  return out;
}

/**
 * Il mese con i giorni che hanno qualcosa. Le frecce cambiano mese, il titolo torna a oggi; un tocco su un giorno lo
 * sceglie e sotto si vedono i suoi impegni, da aprire o aggiungere.
 */
export function MonthWidget(_: WidgetProps) {
  const { items, version } = useAgenda();
  const [shown, setShown] = useState<string | null>(null); // primo del mese guardato; null = quello di oggi
  const [picked, setPicked] = useState<string | null>(null); // giorno scelto; null = oggi
  const [sheet, setSheet] = useState<OpenItem | null>(null);
  useAgendaSync();
  const day = today();
  const first = shown ?? firstOfMonth(day);
  const sel = picked ?? day;
  const start = mondayOf(first);
  const days = Array.from({ length: 42 }, (_x, i) => addDays(start, i));
  const byDay = useMemo(() => {
    const m = new Map<string, Occurrence[]>();
    for (const o of occurrences([...items.values()], start, addDays(start, 42))) for (const d of daysOf(o)) m.set(d, [...(m.get(d) ?? []), o]);
    return m;
  }, [items, version, start]); // eslint-disable-line react-hooks/exhaustive-deps
  const ofDay = useMemo(() => occurrences([...items.values()], sel, addDays(sel, 1)), [items, version, sel]); // eslint-disable-line react-hooks/exhaustive-deps
  const month = first.slice(0, 7);
  const weeks = days.slice(35).some((d) => d.startsWith(month)) ? 6 : days.slice(28, 35).some((d) => d.startsWith(month)) ? 5 : 4;
  const pick = (d: string) => {
    setPicked(d === day ? null : d);
    if (!d.startsWith(month)) setShown(firstOfMonth(d) === firstOfMonth(day) ? null : firstOfMonth(d));
  };
  const step = (n: number) => {
    const m = firstOfMonth(addMonths(first, n));
    setShown(m === firstOfMonth(day) ? null : m);
  };
  const selName = relDay(sel, day);
  return (
    <div className="dk-card wx-month" style={{ "--weeks": weeks } as CSSProperties}>
      <div className="wx-month-head">
        <button
          className="wm-title"
          onClick={() => {
            setShown(null);
            setPicked(null);
          }}
          aria-label="Torna a oggi"
        >
          {new Date(`${first}T12:00`).toLocaleDateString("it-IT", { month: "long", year: "numeric" })}
        </button>
        <button className="wx-x" onClick={() => step(-1)} aria-label="Mese prima">
          <Icon name="left" size={16} />
        </button>
        <button className="wx-x" onClick={() => step(1)} aria-label="Mese dopo">
          <Icon name="right" size={16} />
        </button>
      </div>
      <div className="wx-grid" style={{ gridTemplateRows: `auto repeat(${weeks}, minmax(0, 1fr))` }}>
        {["L", "M", "M", "G", "V", "S", "D"].map((d, i) => (
          <small key={i}>{d}</small>
        ))}
        {days.slice(0, weeks * 7).map((d) => {
          const busy = (byDay.get(d) ?? []).filter((o) => !o.done).length;
          return (
            <button
              key={d}
              className={`wx-day${d.startsWith(month) ? "" : " out"}${d === day ? " today" : ""}${d === sel ? " sel" : ""}`}
              onClick={() => pick(d)}
              aria-pressed={d === sel}
              aria-label={`${new Date(`${d}T12:00`).toLocaleDateString("it-IT", { day: "numeric", month: "long" })}${busy ? `, ${busy} in agenda` : ""}`}
            >
              <span>{Number(d.slice(8))}</span>
              {busy > 0 && (
                <i aria-hidden>
                  {Array.from({ length: Math.min(3, busy) }, (_x, i) => (
                    <i key={i} />
                  ))}
                </i>
              )}
            </button>
          );
        })}
      </div>
      <div className="wx-month-day">
        <b>{selName}</b>
        <div className="wc-list">
          {ofDay.map((o) => (
            <button key={`${o.id}:${o.key}`} className={`wx-occ${o.done ? " done" : ""}`} onClick={() => setSheet(openOcc(o, sel))}>
              <Icon name={KIND_ICON[o.kind]} size={12} />
              {!o.allDay && <small>{timeOf(o.start)}</small>}
              <span>{o.title}</span>
            </button>
          ))}
          {!ofDay.length && <span className="wx-quiet">Niente in agenda</span>}
        </div>
        <button className="wx-x" onClick={() => setSheet({ kind: "event", day: sel })} aria-label={`Aggiungi un impegno: ${selName}`}>
          <Icon name="plus" size={16} />
        </button>
      </div>
      {sheet && <AgendaSheet open={sheet} onClose={() => setSheet(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ adesivo e dado

/** Un'emoji grande con una scritta: decorazione, umore della giornata. Un tocco la fa saltare. */
export function StickerWidget(p: WidgetProps) {
  const [hop, setHop] = useState(0);
  return (
    <button
      key={hop}
      className={`dk-card wx-sticker${hop ? " bounce" : ""}`}
      onClick={() => {
        navigator.vibrate?.(15);
        setHop((h) => h + 1);
      }}
      aria-label={opt(p, "text", "Adesivo")}
    >
      <span className="wx-emoji">{opt(p, "emoji", "🚀")}</span>
      {opt(p, "text", "") && <b>{opt(p, "text", "")}</b>}
    </button>
  );
}

const DICE = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
/** Dado, moneta o "scegli tu per me" da una lista: quando non sai decidere. Senza scelte, un tocco le chiede. */
export function DiceWidget(p: WidgetProps) {
  const mode = opt(p, "mode", "dice");
  const choices = opt(p, "choices", "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const empty = mode === "list" && choices.length < 2;
  const faces = mode === "coin" ? ["Testa", "Croce"] : mode === "list" ? choices : DICE;
  const [rolled, setRolled] = useState<string | null>(null);
  const face = rolled && faces.includes(rolled) ? rolled : null; // cambiando modo o scelte il risultato di prima non vale
  const [rolling, setRolling] = useState(false);
  const [asking, setAsking] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval>>(undefined);
  useEffect(() => () => clearInterval(timer.current), []);
  const toast = useToast();
  const roll = () => {
    if (empty) return setAsking(true);
    if (rolling) return;
    setRolling(true);
    navigator.vibrate?.([10, 40, 10, 40, 10]);
    let n = 0;
    timer.current = setInterval(() => {
      setRolled(faces[Math.floor(Math.random() * faces.length)]);
      if (++n >= 9) {
        clearInterval(timer.current);
        setRolling(false);
        navigator.vibrate?.(25);
      }
    }, 70);
  };
  const label = mode === "coin" ? "Testa o croce" : mode === "list" ? opt(p, "title", "Scegli tu") : "Dado";
  return (
    <>
      <button className={`dk-card wx-dice${rolling ? " rolling" : ""}${face && mode === "list" ? " words" : ""}`} onClick={roll} aria-label={empty ? `${label}: scrivi le scelte` : `${label}: lancia`}>
        <b>{face ?? (mode === "coin" ? "🪙" : mode === "list" ? "🎯" : "🎲")}</b>
        <small>{rolling ? "…" : empty ? "tocca e scrivi le scelte" : face ? label : `${label} · tocca`}</small>
      </button>
      {asking && (
        <PromptSheet
          title="Fra cosa scelgo? (separa con la virgola)"
          initial={choices.join(", ")}
          confirm="Fatto"
          onClose={() => setAsking(false)}
          onSubmit={(v) => {
            const list = v.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
            if (list.length < 2) return toast("Servono almeno due scelte, separate da una virgola", true);
            p.setOptions({ choices: list.join("\n") });
          }}
        />
      )}
    </>
  );
}
