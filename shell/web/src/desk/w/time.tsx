// Widget del tempo: timer, pomodoro, cronometro, conto alla rovescia, fusi orari, orologio analogico, avanzamento.
// Lo stato che conta (quando finisce un timer, da quando gira il cronometro) sta nelle opzioni del widget, cioè nella
// configurazione sul Mac: ricaricando la pagina o girando il telefono il timer continua. Gli allarmi li suona
// desk/alarms.ts, anche se stai guardando un'altra sezione.
import { useEffect, useState, type CSSProperties } from "react";
import { Icon } from "../../icons";
import { Sheet, useToast } from "../../ui";
import { opt, type WidgetProps } from "../widgets";
import { unlockSound } from "../alarms";
import { cityOf, diffText, zoneTime } from "./zones";
import "../../styles/w-time.css";

/** Ridisegna ogni `ms` mentre `on`. */
function useTick(on: boolean, ms = 250) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [on, ms]);
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${m}:${String(s % 60).padStart(2, "0")}`;
};

/** L'anello del tempo che resta. */
function Dial({ frac, children, tone = "", long = false }: { frac: number; children: React.ReactNode; tone?: string; /** con le ore: caratteri più stretti */ long?: boolean }) {
  const r = 44;
  const c = 2 * Math.PI * r;
  return (
    <span className={`wt-dial ${tone}${long ? " long" : ""}`}>
      <svg viewBox="0 0 100 100" aria-hidden>
        <circle cx="50" cy="50" r={r} className="wt-dial-bg" />
        <circle cx="50" cy="50" r={r} className="wt-dial-fg" strokeDasharray={`${Math.max(0, Math.min(1, frac)) * c} ${c}`} transform="rotate(-90 50 50)" />
      </svg>
      <span className="wt-dial-in">{children}</span>
    </span>
  );
}

// ------------------------------------------------------------------ timer

const PRESETS = [1, 3, 5, 10, 15, 25, 45];
const MIN = 60_000;

/** Nel 1×1 non c'è la colonna coi comandi: in pausa l'azzeramento sta in un ✕ nell'angolo (w-time.css lo mostra solo lì). */
function CornerReset({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button className="wt-corner" onClick={onClick} aria-label={label}>
      <i>
        <Icon name="close" size={13} />
      </i>
    </button>
  );
}

/** Opzioni salvate: endAt = quando finisce (0 = fermo), left = quanto restava in pausa, span = durata di questo giro. */
export function TimerWidget(p: WidgetProps) {
  const minutes = opt(p, "minutes", 5);
  const endAt = opt(p, "endAt", 0);
  const left = opt(p, "left", 0);
  const label = opt(p, "label", "");
  const running = endAt > 0 && endAt > Date.now();
  const done = endAt > 0 && endAt <= Date.now();
  const active = running || done || left > 0;
  useTick(running);
  const total = (active && opt(p, "span", 0)) || minutes * MIN;
  const rest = running ? endAt - Date.now() : left || total;
  const start = (ms: number, span: number, patch: Record<string, number> = {}) => {
    unlockSound();
    p.setOptions({ ...patch, endAt: Date.now() + ms, left: 0, span });
  };
  const reset = () => p.setOptions({ endAt: 0, left: 0, span: 0 });
  const toggle = () => (done ? reset() : running ? p.setOptions({ endAt: 0, left: endAt - Date.now() }) : start(rest, total));
  // mentre gira allunga; in pausa allunga quello che resta; suonato, riparte da lì ("ancora 5 minuti")
  const add = (m: number) => {
    if (done) return start(m * MIN, m * MIN);
    if (running) return (unlockSound(), p.setOptions({ endAt: endAt + m * MIN, span: total + m * MIN }));
    p.setOptions({ left: rest + m * MIN, span: total + m * MIN });
  };
  return (
    <div className={`dk-card wt-timer${done ? " ring" : ""}${active ? " active" : ""}`}>
      <button className="wt-main" onClick={toggle} aria-label={done ? "Ferma l'allarme" : running ? "Pausa" : left ? "Riprendi il timer" : "Avvia il timer"}>
        <Dial frac={done ? 1 : rest / total} tone={done ? "done" : running ? "run" : ""} long={!done && rest >= 60 * MIN}>
          <b>{done ? "Fatto" : mmss(rest)}</b>
          <small>{done ? "tocca" : running ? "pausa" : left ? "riprendi" : label || "via"}</small>
        </Dial>
      </button>
      <div className="wt-side">
        {active && label && <span className="wt-label">{label}</span>}
        <div className="wt-presets">
          {active
            ? [1, 5].map((m) => (
                <button key={m} className="chip" onClick={() => add(m)} aria-label={`Aggiungi ${m} minut${m === 1 ? "o" : "i"}`}>
                  +{m}′
                </button>
              ))
            : PRESETS.map((m) => (
                <button key={m} className={`chip${m === minutes ? " on" : ""}`} onClick={() => start(m * MIN, m * MIN, { minutes: m })} aria-label={`Timer di ${m} minut${m === 1 ? "o" : "i"}`}>
                  {m}′
                </button>
              ))}
          {active && (
            <button className="chip" onClick={reset}>
              Azzera
            </button>
          )}
        </div>
      </div>
      {left > 0 && !running && !done && <CornerReset onClick={reset} label="Azzera il timer" />}
    </div>
  );
}

// ------------------------------------------------------------------ pomodoro

type Phase = "work" | "short" | "long";
const PHASE: Record<Phase, string> = { work: "Concentrazione", short: "Pausa", long: "Pausa lunga" };
const todayKey = () => new Date().toLocaleDateString("sv-SE");

export function PomodoroWidget(p: WidgetProps) {
  const work = opt(p, "work", 25);
  const short = opt(p, "short", 5);
  const long = opt(p, "long", 15);
  const phase = opt(p, "phase", "work") as Phase;
  const endAt = opt(p, "endAt", 0);
  const left = opt(p, "left", 0);
  const day = opt(p, "day", "");
  const count = day === todayKey() ? opt(p, "count", 0) : 0;
  const len = (ph: Phase) => (ph === "work" ? work : ph === "short" ? short : long) * 60_000;
  const running = endAt > Date.now();
  const done = endAt > 0 && endAt <= Date.now();
  useTick(running);
  const rest = running ? endAt - Date.now() : left || len(phase);
  const reset = () => p.setOptions({ endAt: 0, left: 0, phase: "work" });
  // salta: alla fase dopo, senza contare un pomodoro non finito; se stava girando riparte subito
  const skip = () => {
    const n: Phase = phase === "work" ? "short" : "work";
    if (running) unlockSound();
    p.setOptions({ phase: n, left: 0, endAt: running ? Date.now() + len(n) : 0, day: todayKey(), count });
  };
  const next = (): { phase: Phase; count: number } => {
    if (phase !== "work") return { phase: "work", count };
    const c = count + 1;
    return { phase: c % 4 === 0 ? "long" : "short", count: c };
  };
  const tap = () => {
    unlockSound();
    if (done) {
      // finita una fase: si parte con la successiva (dopo 4 pomodori la pausa lunga)
      const n = next();
      return p.setOptions({ phase: n.phase, count: n.count, day: todayKey(), endAt: Date.now() + len(n.phase), left: 0 });
    }
    if (running) return p.setOptions({ endAt: 0, left: endAt - Date.now() });
    p.setOptions({ endAt: Date.now() + rest, left: 0, day: todayKey(), count });
  };
  return (
    <div className={`dk-card wt-pomo ph-${phase}${done ? " ring" : ""}`}>
      <button className="wt-main" onClick={tap} aria-label={done ? "Avanti" : running ? "Pausa" : "Avvia"}>
        <Dial frac={done ? 1 : rest / len(phase)} tone={done ? "done" : running ? "run" : ""} long={!done && rest >= 60 * MIN}>
          <b>{done ? "Fatto" : mmss(rest)}</b>
          <small>{done ? (phase === "work" ? "pausa?" : "si riparte?") : running ? "pausa" : left ? "riprendi" : phase === "work" ? "via" : "pausa: via"}</small>
        </Dial>
      </button>
      <div className="wt-side">
        <span className="wt-label">{PHASE[phase]}</span>
        <span className="wt-dots" aria-hidden>
          {Array.from({ length: Math.max(4, Math.ceil((count + 1) / 4) * 4) }, (_, i) => (
            <i key={i} className={i < count ? "on" : ""} />
          ))}
        </span>
        <small className="wt-sub">{count === 1 ? "1 pomodoro oggi" : `${count} pomodori oggi`}</small>
        <div className="wt-presets">
          {!done && (
            <button className="chip" onClick={skip} aria-label={phase === "work" ? "Salta alla pausa" : "Salta la pausa"}>
              Salta
            </button>
          )}
          {(running || left > 0 || done || phase !== "work") && (
            <button className="chip" onClick={reset} aria-label="Ricomincia dal lavoro">
              Azzera
            </button>
          )}
        </div>
      </div>
      {left > 0 && !running && !done && <CornerReset onClick={reset} label="Azzera il pomodoro" />}
    </div>
  );
}

// ------------------------------------------------------------------ cronometro

/** 75 s → "1:15.0"; dall'ora in su "1:02:03" (i decimi non servono più e non ci starebbero). */
const watch = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}.${Math.floor((ms % 1000) / 100)}`;
};
/** I giri stanno nelle opzioni come testo: i tempi totali (ms) a cui hai toccato "Giro", separati da virgola. */
const lapsOf = (t: string) => t.split(",").map(Number).filter((n) => n > 0);

export function StopwatchWidget(p: WidgetProps) {
  const startAt = opt(p, "startAt", 0);
  const acc = opt(p, "acc", 0);
  const laps = lapsOf(opt(p, "laps", ""));
  const running = startAt > 0;
  useTick(running, 100);
  const ms = acc + (running ? Date.now() - startAt : 0);
  const wide = p.item.w >= 2;
  const rows = laps.map((t, i) => ({ n: i + 1, ms: t - (laps[i - 1] ?? 0) })).reverse();
  return (
    <div className={`dk-card wt-stop${wide && (running || rows.length) ? " wide" : ""}`}>
      <button className="wt-big" onClick={() => p.setOptions(running ? { startAt: 0, acc: ms } : { startAt: Date.now() })} aria-label={running ? "Ferma" : "Avvia"}>
        <b className={running ? "run" : ""}>{watch(ms)}</b>
        <small>{running ? "tocca per fermare" : ms ? "tocca per riprendere" : "cronometro"}</small>
      </button>
      {wide && (running || ms > 0) && (
        <div className="wt-laps">
          {running ? (
            <button className="chip" onClick={() => p.setOptions({ laps: [...laps, Math.round(ms)].slice(-50).join(",") })}>
              Giro
            </button>
          ) : (
            <button className="chip" onClick={() => p.setOptions({ startAt: 0, acc: 0, laps: "" })}>
              Azzera
            </button>
          )}
          {rows.length > 0 && (
            <div className="wt-lap-list">
              {rows.map((r) => (
                <span key={r.n}>
                  <small>{r.n}</small> {watch(r.ms)}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      {!wide && !running && ms > 0 && <CornerReset onClick={() => p.setOptions({ startAt: 0, acc: 0, laps: "" })} label="Azzera il cronometro" />}
    </div>
  );
}

// ------------------------------------------------------------------ conto alla rovescia

/** "25/12", "25/12/2027", "25-12", "2026-12-25" → "AAAA-MM-GG"; senza anno, la prossima volta che arriva. */
export function parseDay(s: string, now = new Date()): string | null {
  const t = s.trim();
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  const it = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(t);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (it) {
    [d, m] = [Number(it[1]), Number(it[2])];
    y = it[3] ? Number(it[3].length === 2 ? `20${it[3]}` : it[3]) : now.getFullYear();
    // senza anno: se quel giorno è già passato quest'anno, è quello dell'anno prossimo
    if (!it[3] && new Date(y, m - 1, d) < new Date(now.getFullYear(), now.getMonth(), now.getDate())) y++;
  } else return null;
  const x = new Date(y, m - 1, d);
  if (x.getFullYear() !== y || x.getMonth() !== m - 1 || x.getDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Nome e giorno in un foglio solo: la prima volta e ogni volta che tocchi la card. */
function CountdownSheet({ p, date, onClose }: { p: WidgetProps; date: string; onClose: () => void }) {
  const [title, setTitle] = useState(opt(p, "title", ""));
  const [day, setDay] = useState(date);
  const ok = !!title.trim() && !!parseDay(day);
  const save = () => {
    if (!ok) return;
    onClose();
    p.setOptions({ title: title.trim(), date: parseDay(day)! });
  };
  return (
    <Sheet title="Quanto manca a…" onClose={onClose}>
      <input className="field" value={title} placeholder="Vacanze, esame, compleanno…" onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} aria-label="A cosa" autoFocus={!title} />
      <input className="field" type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="Giorno" />
      <div className="sheet-row">
        <button className="btn" onClick={onClose}>
          Annulla
        </button>
        <button className="btn primary" disabled={!ok} onClick={save}>
          Fatto
        </button>
      </div>
    </Sheet>
  );
}

export function CountdownWidget(p: WidgetProps) {
  const [editing, setEditing] = useState(false);
  const title = opt(p, "title", "");
  // in Modifica la data si scrive come viene: 25/12, 25/12/2027 o 2026-12-25 (con o senza l'ora)
  const raw = opt(p, "date", "").trim();
  const date = parseDay(raw.replace(/[T ].*$/, ""), new Date(p.now));
  const sheet = editing && <CountdownSheet p={p} date={date ?? ""} onClose={() => setEditing(false)} />;
  if (!title || !date)
    return (
      <>
        <button className="dk-card wd-wait" onClick={() => setEditing(true)} aria-label="Scegli a cosa contare i giorni">
          <Icon name="calendar" size={18} />
          {raw && !date ? `Non capisco la data "${raw}": tocca` : "Tocca: a cosa manca?"}
        </button>
        {sheet}
      </>
    );
  const startOfToday = new Date(new Date(p.now).toDateString()).getTime();
  const days = Math.round((new Date(`${date}T00:00`).getTime() - startOfToday) / 86_400_000);
  const big = days === 0 ? "Oggi" : days === 1 ? "Domani" : days === -1 ? "Ieri" : `${Math.abs(days)}`;
  return (
    <>
      <button className={`dk-card wt-count${days === 0 ? " today" : ""}${Math.abs(days) < 2 ? " word" : ""}`} onClick={() => setEditing(true)} aria-label={`${title}: cambia nome o giorno`}>
        <b>{big}</b>
        {Math.abs(days) > 1 && <small>{days > 0 ? "giorni a" : "giorni da"}</small>}
        <span>{title}</span>
        <small className="wt-when">{new Date(`${date}T12:00`).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })}</small>
      </button>
      {sheet}
    </>
  );
}

// ------------------------------------------------------------------ fusi orari

export function WorldClockWidget(p: WidgetProps) {
  const cities = (opt(p, "zones", "").trim() || "Londra, New York, Tokyo")
    .split(",")
    .map((z) => z.trim())
    .filter(Boolean)
    .slice(0, 6)
    .map(cityOf);
  return (
    <div className="dk-card wt-world" style={{ "--n": cities.length } as CSSProperties}>
      {cities.map((c, i) => {
        const z = c.tz ? zoneTime(c.tz, p.now) : null;
        return (
          <span key={`${c.label}-${i}`} className="wt-zone">
            <span className="wt-city">{c.label}</span>
            <b>{z ? z.time : "–:–"}</b>
            {/* di lato resta solo il giorno diverso; in verticale (w-time.css) anche di quanto è avanti o indietro */}
            {z ? (
              <small className={z.day ? "" : "same"}>
                {z.day > 0 ? "domani" : z.day < 0 ? "ieri" : ""}
                <i>
                  {z.day ? " · " : ""}
                  {diffText(z.diff)}
                </i>
              </small>
            ) : (
              <small>non la conosco</small>
            )}
          </span>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ orologio analogico

export function AnalogWidget(p: WidgetProps) {
  useTick(true, 1000);
  const d = new Date();
  const s = d.getSeconds();
  const m = d.getMinutes() + s / 60;
  const h = (d.getHours() % 12) + m / 60;
  const hand = (deg: number, len: number, cls: string) => <line x1="50" y1="50" x2={50 + len * Math.sin((deg * Math.PI) / 180)} y2={50 - len * Math.cos((deg * Math.PI) / 180)} className={cls} />;
  return (
    <div className="dk-card wt-analog">
      <svg viewBox="0 0 100 100" aria-label={d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}>
        <circle cx="50" cy="50" r="47" className="wt-face" />
        {Array.from({ length: 12 }, (_, i) => (
          <line key={i} x1="50" y1="7" x2="50" y2={i % 3 ? 11 : 14} className="wt-tick" transform={`rotate(${i * 30} 50 50)`} />
        ))}
        {hand(h * 30, 25, "wt-h")}
        {hand(m * 6, 36, "wt-m")}
        {opt(p, "seconds", true) && hand(s * 6, 40, "wt-s")}
        <circle cx="50" cy="50" r="2.6" className="wt-pin" />
      </svg>
    </div>
  );
}

// ------------------------------------------------------------------ avanzamento di giorno, settimana, mese, anno

export function ProgressWidget(p: WidgetProps) {
  const d = new Date(p.now);
  const day = (d.getHours() * 60 + d.getMinutes()) / 1440;
  const wd = (d.getDay() + 6) % 7; // lunedì = 0
  const week = (wd + day) / 7;
  const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const month = (d.getDate() - 1 + day) / dim;
  const y0 = new Date(d.getFullYear(), 0, 1).getTime();
  const year = (d.getTime() - y0) / (new Date(d.getFullYear() + 1, 0, 1).getTime() - y0);
  const daysLeft = (n: number) => (n <= 0 ? "ultimo giorno" : n === 1 ? "resta 1 giorno" : `restano ${n} giorni`);
  const hoursLeft = Math.floor((1 - day) * 24);
  const yearLeft = Math.round((new Date(d.getFullYear(), 11, 31).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  const rows: [string, number, string][] = [
    ["Giorno", day, hoursLeft < 1 ? "meno di un'ora" : hoursLeft === 1 ? "resta 1 ora" : `restano ${hoursLeft} ore`],
    ["Settimana", week, daysLeft(6 - wd)],
    ["Mese", month, daysLeft(dim - d.getDate())],
    ["Anno", year, daysLeft(yearLeft)],
  ];
  return (
    <div className="dk-card wt-progress">
      {rows.map(([k, v, rest]) => (
        <span key={k} className="gl-row">
          <span className="wt-k">
            {k}
            <small>{rest}</small>
          </span>
          <i className="gl-bar">
            <i style={{ width: `${v * 100}%` }} />
          </i>
          <span className="gl-v">{Math.floor(v * 100)}%</span>
        </span>
      ))}
    </div>
  );
}
