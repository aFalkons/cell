// La Home della Plancia: il colpo d'occhio sulla scrivania.
// - In alto una fascia: ora, meteo, quote di Claude (5 ore e settimana, "a questo ritmo finisci tra…"), stato del Mac.
// - In mezzo tre colonne: musica del Mac, agenti (chi ti aspetta prima), cose di oggi da spuntare con un tocco.
// - In fondo i tasti preferiti (la prima riga dei Tasti).
import { useEffect, useMemo, useRef, useState } from "react";
import { isTablet } from "../platform";
import { useInventory } from "../hub";
import { Icon } from "../icons";
import { gb, rateShort, runsOutIn, sky, span, useMac, useQuota, useWeather } from "./glance";
import { addDays, nowLocal, occurrences, overdue, setDone, timeOf, today, undated, type Occurrence } from "../agenda/core";
import { agendaStore, useAgenda } from "../agenda/store";
import { KIND_ICON } from "../agenda/rows";
import { AgentsCard } from "./AgentsCard";
import { AgendaSheet, openOcc, useAgendaSync, type OpenItem } from "./w/agendaBits";
import type { OpenSection } from "./Desk";
import { DeckStrip } from "./Deck";
import { MusicCard } from "./Music";
import { useCityPrompt, WeatherSheet } from "./w/weather";

export function Home({ open, waiting }: { open: OpenSection; waiting: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="dk-home">
      <header className="gl-top">
        <ClockBlock now={now} />
        <WeatherBlock />
        <QuotaBlock now={now} />
        <MacBlock />
      </header>
      <div className="dk-mid">
        {/* sull'iPad è il contenitore su cui la card misura la copertina (tablet.css); sul telefono non c'è */}
        <div className="mu-host">
          <MusicCard onOpen={() => open("music")} />
        </div>
        <AgentsCard now={now} waiting={waiting} onOpen={() => open("agents")} onAgent={(agent) => open("agents", { agent })} />
        <TodayCard onOpen={() => open("today")} />
      </div>
      <DeckStrip onOpen={() => open("deck")} />
    </div>
  );
}

export function ClockBlock({ now }: { now: number }) {
  const d = new Date(now);
  const { connected, inv } = useInventory();
  return (
    <div className="gl-clock">
      <span className="dk-time">{d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}</span>
      <span className="dk-date">{d.toLocaleDateString("it-IT", { weekday: "short", day: "numeric", month: "short" })}</span>
      {/* il Mac si nomina solo quando non risponde: altrimenti basta il pallino verde */}
      <span className={`dk-mac ${connected ? "on" : inv ? "off" : "wait"}`} title={connected ? "Mac collegato" : "Mac non raggiungibile"}>
        <i />
        {connected ? "Mac" : inv ? "Mac non risponde" : "collego…"}
      </span>
    </div>
  );
}

/** Il meteo della città scelta: un tocco apre le previsioni (la prima volta, e dal nome nel foglio, si sceglie la città). */
export function WeatherBlock() {
  const { place, weather: w, error, loading } = useWeather();
  const [open, setOpen] = useState(false);
  const city = useCityPrompt();
  const s = w ? sky(w.code, w.day) : null;
  return (
    <>
      <button className="gl-block gl-weather" onClick={() => (place ? setOpen(true) : city.ask())} aria-label={place ? `Meteo di ${place.name}: apri le previsioni` : "Scegli la città del meteo"}>
        {!place ? (
          <span className="gl-hint">
            <Icon name="cloudSun" size={22} />
            Meteo: scegli la città
          </span>
        ) : (
          <>
            <Icon name={s?.icon ?? "cloud"} size={30} className="gl-sky" />
            <span className="gl-weather-text">
              <b>{w ? `${Math.round(w.temp)}°` : "–°"}</b>
              <small>{s ? s.text : loading || !error ? "…" : error}</small>
              <small>
                {place.name}
                {w && Number.isFinite(w.max) ? ` · ${Math.round(w.max)}° / ${Math.round(w.min)}°` : ""}
              </small>
            </span>
          </>
        )}
      </button>
      {open && <WeatherSheet onClose={() => setOpen(false)} />}
      {city.sheet}
    </>
  );
}

/** Un anello col riempimento della quota: azzurro, poi ambra sopra il 60%, rosso sopra l'85%. */
function Ring({ pct }: { pct: number }) {
  const r = 17;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, pct));
  return (
    <svg className={`gl-ring${p >= 85 ? " hot" : p >= 60 ? " warm" : ""}`} viewBox="0 0 44 44" width={44} height={44} aria-hidden>
      <circle cx="22" cy="22" r={r} className="gl-ring-bg" />
      <circle cx="22" cy="22" r={r} className="gl-ring-fg" strokeDasharray={`${(p / 100) * c} ${c}`} transform="rotate(-90 22 22)" />
      <text x="22" y="26.5" textAnchor="middle">
        {Math.round(p)}
      </text>
    </svg>
  );
}

/** Le quote di Claude: il limite delle 5 ore e quello della settimana, con il reset e "a questo ritmo". */
export function QuotaBlock({ now }: { now: number }) {
  const { data: q, error } = useQuota();
  // le 5 ore (se c'è una finestra aperta) e la settimana; se ne manca una, la settimana del modello
  const all = q?.limits ?? [];
  const sorted = [...all.filter((l) => l.kind === "session" || l.kind === "weekly"), ...all.filter((l) => l.kind === "weekly_model")];
  // le prime due sempre; le altre (il limite del modello) solo dove c'è posto: widget alto (w-mac.css)
  const shown = sorted.slice(0, 4);
  if (!q || !shown.length)
    return (
      <div className="gl-block gl-quota">
        <span className="gl-hint">
          <Icon name="agent" size={20} />
          {q?.error ?? error ?? "Quote di Claude…"}
        </span>
      </div>
    );
  return (
    <div className="gl-block gl-quota" title={q.error}>
      {shown.map((l, i) => {
        const out = runsOutIn(l, now);
        return (
          <span key={l.label} className={`gl-limit${i > 1 ? " gl-extra" : ""}`}>
            <Ring pct={l.percent} />
            <span className="gl-limit-text">
              <b>{l.kind === "weekly_model" ? `Sett. ${l.label.split("· ").pop()}` : l.label}</b>
              {out != null ? <small className="warn">fine tra {span(out)}</small> : <small>{l.resetsAt ? `reset ${span(l.resetsAt - now)}` : q.plan}</small>}
            </span>
          </span>
        );
      })}
    </div>
  );
}

/** Il Mac in quattro righe: CPU, memoria, batteria, rete. */
export function MacBlock() {
  const { data: m, error } = useMac();
  // l'hub a volte non riesce a leggere la CPU (null): si tiene l'ultima lettura buona invece di mostrare "–"
  const lastCpu = useRef<number | null>(null);
  if (m?.cpu != null) lastCpu.current = m.cpu;
  const cpu = m?.cpu ?? lastCpu.current;
  const bar = (pct: number) => (
    <i className={`gl-bar${pct >= 85 ? " hot" : pct >= 60 ? " warm" : ""}`}>
      <i style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
    </i>
  );
  if (!m) return <div className="gl-block gl-mac gl-hint">{error ?? "Mac…"}</div>;
  const memPct = m.mem ? (m.mem.used / m.mem.total) * 100 : 0;
  return (
    <div className="gl-block gl-mac">
      <span className="gl-row">
        <span className="gl-k">CPU</span>
        {bar(cpu ?? 0)}
        <span className="gl-v">{cpu ?? "–"}%</span>
      </span>
      <span className="gl-row">
        <span className="gl-k">RAM</span>
        {bar(memPct)}
        <span className="gl-v">{m.mem ? `${gb(m.mem.used)}/${gb(m.mem.total)}G` : "–"}</span>
      </span>
      {/* il disco solo nel widget, se è abbastanza alto (w-mac.css) */}
      {m.disk && (
        <span className="gl-row gl-extra">
          <span className="gl-k">Disco</span>
          {bar((m.disk.used / m.disk.total) * 100)}
          <span className="gl-v">{gb(m.disk.total - m.disk.used)}G liberi</span>
        </span>
      )}
      <span className="gl-row gl-small">
        {m.battery && (
          <span className={m.battery.percent <= 20 && !m.battery.plugged ? "low" : ""}>
            {m.battery.charging ? "⚡" : "🔋"} {m.battery.percent}%
          </span>
        )}
        {m.net && (
          <span>
            ↓{rateShort(m.net.rx)} ↑{rateShort(m.net.tx)}
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * Oggi: prima le cose in ritardo, poi quelle di oggi in ordine di ora, poi le cose da fare senza data. Ci sono tutte:
 * l'elenco scorre. Le cose da fare si spuntano qui, un tocco sul resto della riga apre la scheda, + ne aggiunge una.
 */
export function TodayCard({ onOpen }: { onOpen: () => void }) {
  const { items, version } = useAgenda();
  const [sheet, setSheet] = useState<OpenItem | null>(null);
  useAgendaSync();
  const day = today();
  const now = nowLocal();
  const rows = useMemo(() => {
    const all = [...items.values()];
    const late = overdue(all, day).map((o) => ({ o, late: true }));
    const todays = occurrences(all, day, addDays(day, 1)) // giorni [da, a)
      // gli eventi già finiti escono dalla Home: c'è poco spazio, conta quello che viene
      .filter((o) => o.kind === "task" || o.allDay || o.end > now)
      .map((o) => ({ o, late: false }));
    const loose = undated(all)
      .filter((it) => !it.done)
      .map((it) => ({ o: asOccurrence(it.id, day), late: false }))
      .filter((r): r is { o: Occurrence; late: boolean } => r.o !== null);
    return [...late, ...todays, ...loose];
  }, [items, version, day, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const left = rows.filter((r) => r.o.kind === "task" && !r.o.done).length;
  const events = rows.filter((r) => r.o.kind !== "task").length;
  const sum = [left ? `${left} da fare` : "", events ? `${events} ${events === 1 ? "impegno" : "impegni"}` : ""].filter(Boolean).join(" · ") || (rows.length ? "tutto fatto" : "");
  const toggle = (o: Occurrence) => {
    navigator.vibrate?.(10);
    agendaStore.put(setDone(o.item, o.key, !o.done));
  };
  const add = () => setSheet({ kind: "task", day });
  return (
    <div className="dk-card dk-today-card">
      <div className="dk-today-head">
        <button className="dk-card-head dk-today-open" onClick={onOpen} aria-label="Apri Oggi">
          <Icon name="calendar" size={16} />
          <b>Oggi</b>
          <span className="dk-card-more">
            <span>{sum}</span> <Icon name="right" size={14} />
          </span>
        </button>
        <button className="dk-today-add" onClick={add} aria-label="Nuova cosa da fare">
          <Icon name="plus" size={18} />
        </button>
      </div>
      {!rows.length && (
        <button className="dk-today-none" onClick={add}>
          <Icon name="checkSquare" size={26} />
          <b>Giornata libera</b>
          <small>Tocca per aggiungere una cosa da fare</small>
        </button>
      )}
      {rows.length > 0 && (
        <div className="dk-today-list">
          {rows.map(({ o, late }) => {
            const task = o.kind === "task";
            const live = !task && !o.allDay && o.start <= now && o.end > now;
            return (
              <div key={`${o.id}:${o.key}`} className={`dk-occ k-${o.kind}${o.done ? " done" : ""}${late ? " late" : ""}${live ? " live" : ""}`}>
                {task && (
                  <button className="dk-check" role="checkbox" aria-checked={!!o.done} aria-label={o.done ? `Riapri ${o.title}` : `Fatto: ${o.title}`} onClick={() => toggle(o)}>
                    {o.done && <Icon name="check" size={14} />}
                  </button>
                )}
                <button className="dk-occ-open" onClick={() => setSheet(openOcc(o, day))}>
                  {!task && <span className="dk-occ-time">{o.allDay ? "giorno" : timeOf(o.start)}</span>}
                  <span className="dk-occ-title">
                    {!task && <Icon name={KIND_ICON[o.kind]} size={13} />}
                    <span>{o.title}</span>
                  </span>
                  {late && <small className="dk-late">in ritardo</small>}
                  {live && <small className="dk-now">adesso</small>}
                  {task && !o.allDay && timeOf(o.start) && <small>{timeOf(o.start)}</small>}
                </button>
              </div>
            );
          })}
        </div>
      )}
      {sheet && <AgendaSheet open={sheet} onClose={() => setSheet(null)} />}
    </div>
  );

  /** Una cosa da fare senza data, vista come una "volta" di oggi (così si spunta come le altre). */
  function asOccurrence(id: string, d: string): Occurrence | null {
    const it = items.get(id);
    if (!it) return null;
    return { id: it.id, key: "", kind: it.kind, title: it.title, start: d, end: d, allDay: true, done: it.done, recurring: false, item: it };
  }
}
