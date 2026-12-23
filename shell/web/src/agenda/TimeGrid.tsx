// La griglia a ore per 1, 3 o 7 giorni, come in Google Calendar.
// - Le voci sono blocchi colorati; quelle che si sovrappongono si dividono la larghezza (grid.ts).
// - Tocchi uno spazio vuoto e crei una voce a quella mezz'ora.
// - Tieni premuto un blocco per spostarlo (anche su un altro giorno); trascini il bordo in basso per allungarlo.
// - Scorri di lato per il periodo prima o dopo.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { Icon } from "../icons";
import { addDays, addMinutes, atMinute, dayOf, fmtWeekdayShort, minuteOfDay, minutesBetween, timeOf, type Occurrence } from "./core";
import { layoutDay, type Placed } from "./grid";
import { KIND_ICON } from "./rows";

const HOUR = 52; // px per ora
const SNAP = 15; // minuti
const LONG_PRESS = 350;

type Drag = { mode: "move" | "resize"; min: number; days: number };
export type Change = { start: string; duration?: number };

/** La voce con ora tocca il giorno `d`? (Una che finisce alle 00:00 non tocca il giorno dopo.) */
const inDay = (o: Occurrence, d: string) =>
  dayOf(o.start) === d || (dayOf(o.start) < d && (dayOf(o.end) > d || (dayOf(o.end) === d && minuteOfDay(o.end) > 0)));
const allDayIn = (o: Occurrence, d: string) => o.start <= d && dayOf(o.end) >= d;

export function TimeGrid({
  days,
  occs,
  now,
  open,
  toggle,
  create,
  move,
  swipe,
  pickDay,
}: {
  days: string[];
  occs: Occurrence[];
  now: string;
  open: (o: Occurrence) => void;
  toggle: (o: Occurrence) => void;
  create: (at: string) => void;
  move: (o: Occurrence, c: Change) => void;
  swipe: (dir: 1 | -1) => void;
  pickDay: (d: string) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const cols = useRef<HTMLDivElement>(null);
  const busy = useRef(false); // un blocco si sta trascinando: niente swipe né creazione
  const down = useRef<{ x: number; y: number } | null>(null);
  const [colW, setColW] = useState(300);
  const [expanded, setExpanded] = useState(false);
  const todayStr = dayOf(now);
  const multi = days.length > 1;

  // all'apertura: si parte da un'ora prima di adesso se oggi si vede, altrimenti dalle 7
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el) el.scrollTop = ((days.includes(todayStr) ? Math.max(0, minuteOfDay(now) - 60) : 7 * 60) / 60) * HOUR;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = cols.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setColW(el.clientWidth / days.length));
    ro.observe(el);
    return () => ro.disconnect();
  }, [days.length]);

  const perDay = days.map((d) => ({
    d,
    allDay: occs.filter((o) => o.allDay && allDayIn(o, d)),
    placed: layoutDay(
      occs.filter((o) => !o.allDay && o.kind !== "note" && inDay(o, d)),
      d,
    ),
  }));
  const maxAllDay = Math.max(0, ...perDay.map((p) => p.allDay.length));
  const limit = expanded ? Infinity : multi ? 2 : 3;

  const onDown = (e: RPointerEvent) => {
    down.current = { x: e.clientX, y: e.clientY };
  };
  const onUp = (e: RPointerEvent, d?: string) => {
    const s = down.current;
    down.current = null;
    if (!s || busy.current) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) return swipe(dx < 0 ? 1 : -1);
    // tocco fermo sul vuoto di una colonna: voce nuova a quella mezz'ora
    if (d && Math.hypot(dx, dy) < 10 && !(e.target as HTMLElement).closest(".tg-block")) {
      const top = (e.currentTarget as HTMLElement).getBoundingClientRect().top;
      const min = Math.min(23 * 60 + 30, Math.max(0, Math.floor((((e.clientY - top) / HOUR) * 60) / 30) * 30));
      create(atMinute(d, min));
    }
  };

  const drop = (o: Occurrence, g: Drag) => {
    if (g.mode === "resize") return move(o, { start: o.start, duration: Math.max(SNAP, minutesBetween(o.start, o.end) + g.min) });
    let start = addMinutes(o.start, g.min);
    if (g.days) start = `${addDays(start, g.days)}T${timeOf(start)}`;
    move(o, { start });
  };

  return (
    <div className={`tg${days.length >= 5 ? " narrow" : ""}`} onPointerDown={onDown} onPointerUp={(e) => onUp(e)} onPointerCancel={() => (down.current = null)}>
      {multi && (
        <div className="tg-head">
          <span className="tg-gutter" />
          {days.map((d) => (
            <button key={d} className={`tg-head-day${d === todayStr ? " today" : ""}`} onClick={() => pickDay(d)} aria-label={`Apri ${d}`}>
              <span>{fmtWeekdayShort(d)}</span>
              <b>{Number(d.slice(8))}</b>
            </button>
          ))}
        </div>
      )}
      {maxAllDay > 0 && (
        <div className="tg-allday">
          <span className="tg-gutter">
            {maxAllDay > limit && (
              <button className="tg-more" onClick={() => setExpanded((x) => !x)} aria-label={expanded ? "Mostra meno" : "Mostra tutto"}>
                <Icon name={expanded ? "down" : "right"} size={14} />
              </button>
            )}
          </span>
          {perDay.map(({ d, allDay }) => (
            <div key={d} className="tg-allday-col">
              {allDay.slice(0, limit).map((o) => (
                <div key={o.id + o.key} className={`tg-chip k-${o.kind}${o.done ? " done" : ""}`}>
                  {o.kind === "task" && <button className="tg-chip-check" role="checkbox" aria-checked={!!o.done} aria-label={o.done ? "Riapri" : "Fatto"} onClick={() => toggle(o)} />}
                  <button className="tg-chip-title" onClick={() => open(o)}>
                    {o.title}
                  </button>
                </div>
              ))}
              {allDay.length > limit && (
                <button className="tg-chip-more" onClick={() => setExpanded(true)}>
                  +{allDay.length - limit}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="tg-scroll" ref={scroll}>
        <div className="tg-body" style={{ height: 24 * HOUR }}>
          <div className="tg-hours" aria-hidden>
            {Array.from({ length: 23 }, (_, i) => (
              <span key={i} style={{ top: (i + 1) * HOUR }}>
                {String(i + 1).padStart(2, "0")}:00
              </span>
            ))}
          </div>
          <div className="tg-cols" ref={cols} style={{ "--hour": `${HOUR}px` } as CSSProperties}>
            {perDay.map(({ d, placed }) => (
              <div key={d} className={`tg-col${d === todayStr ? " today" : ""}`} onPointerDown={onDown} onPointerUp={(e) => (e.stopPropagation(), onUp(e, d))}>
                {placed.map((p) => (
                  <Block key={p.o.id + p.o.key} p={p} colW={colW} multi={multi} busy={busy} open={() => open(p.o)} drop={(g) => drop(p.o, g)} />
                ))}
                {d === todayStr && (
                  <div className="tg-now" style={{ top: (minuteOfDay(now) / 60) * HOUR }}>
                    <i />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function Block({ p, colW, multi, busy, open, drop }: { p: Placed; colW: number; multi: boolean; busy: { current: boolean }; open: () => void; drop: (g: Drag) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const st = useRef<{ x: number; y: number; id: number; mode: Drag["mode"]; active: boolean; timer: number } | null>(null);
  const cur = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const clicked = useRef(false);
  const o = p.o;

  // durante il trascinamento la pagina non deve scorrere: si ferma il touchmove (serve non passivo)
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = (e: TouchEvent) => st.current?.active && e.cancelable && e.preventDefault();
    el.addEventListener("touchmove", stop, { passive: false });
    return () => el.removeEventListener("touchmove", stop);
  }, []);

  const start = (e: RPointerEvent, mode: Drag["mode"]) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const el = ref.current!;
    const s = { x: e.clientX, y: e.clientY, id: e.pointerId, mode, active: false, timer: 0 };
    st.current = s;
    const activate = () => {
      s.active = true;
      busy.current = true;
      navigator.vibrate?.(12);
      try {
        el.setPointerCapture(s.id);
      } catch {
        // il dito si è già alzato
      }
      cur.current = { mode, min: 0, days: 0 };
      setDrag(cur.current);
    };
    if (mode === "resize") {
      e.stopPropagation();
      activate();
    } else s.timer = window.setTimeout(activate, LONG_PRESS);
  };
  const moveTo = (e: RPointerEvent) => {
    const s = st.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!s.active) {
      if (Math.hypot(dx, dy) > 8) {
        clearTimeout(s.timer);
        st.current = null; // è uno scorrimento o uno swipe, non un trascinamento
      }
      return;
    }
    cur.current = { mode: s.mode, min: Math.round(((dy / HOUR) * 60) / SNAP) * SNAP, days: multi && s.mode === "move" ? Math.round(dx / colW) : 0 };
    setDrag(cur.current);
  };
  const end = (commit: boolean) => {
    const s = st.current;
    st.current = null;
    if (!s) return;
    clearTimeout(s.timer);
    if (!s.active) return;
    clicked.current = true; // il click che segue il rilascio non deve aprire il modulo
    const g = cur.current;
    cur.current = null;
    setDrag(null);
    setTimeout(() => (busy.current = false), 0);
    if (commit && g && (g.min || g.days)) drop(g);
  };

  const h = (p.height / 60) * HOUR;
  const dh = drag?.mode === "resize" ? (drag.min / 60) * HOUR : 0;
  const preview =
    drag?.mode === "move" && (drag.min || drag.days) ? addMinutes(o.start, drag.min) : drag?.mode === "resize" ? addMinutes(o.end, drag.min) : null;
  return (
    <div
      ref={ref}
      className={`tg-block k-${o.kind}${o.done ? " done" : ""}${drag ? " dragging" : ""}${h < 34 ? " short" : ""}`}
      style={{
        top: (p.top / 60) * HOUR + 1,
        height: Math.max(18, h + dh - 2),
        left: `calc(${p.col} * 100% / ${p.cols} + 1px)`,
        width: `calc(100% / ${p.cols} - 3px)`,
        transform: drag?.mode === "move" ? `translate(${drag.days * colW}px, ${(drag.min / 60) * HOUR}px)` : undefined,
      }}
      onPointerDown={(e) => start(e, "move")}
      onPointerMove={moveTo}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(false)}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (clicked.current) {
          clicked.current = false;
          return;
        }
        open();
      }}
      role="button"
      tabIndex={0}
      aria-label={`${o.title}, ${timeOf(o.start)}`}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && open()}
    >
      <span className="tg-block-title">
        {o.kind !== "event" && <Icon name={KIND_ICON[o.kind]} size={11} />}
        {o.title}
      </span>
      {h >= 34 && (
        <span className="tg-block-time">
          {timeOf(o.start)}–{timeOf(o.end)}
          {o.place ? ` · ${o.place}` : ""}
        </span>
      )}
      {preview && <span className="tg-block-preview">{drag?.mode === "move" ? `${drag.days ? `${fmtWeekdayShort(addDays(dayOf(o.start), drag.days))} ` : ""}${timeOf(preview)}` : `fino alle ${timeOf(preview)}`}</span>}
      <span className="tg-resize" onPointerDown={(e) => start(e, "resize")} aria-hidden />
    </div>
  );
}
