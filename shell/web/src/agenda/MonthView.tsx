// Il mese: una griglia di 5 o 6 settimane con le voci dentro le caselle (nella versione piccola, solo i puntini).
// Tocchi un giorno per sceglierlo; se è già scelto, si apre la sua giornata. Di lato si cambia mese.
import { useMemo, useRef } from "react";
import { addDays, dayOf, firstOfMonth, minuteOfDay, mondayOf, occurrences, weekday, type Item, type Kind, type Occurrence } from "./core";

const NAMES = ["lu", "ma", "me", "gi", "ve", "sa", "do"];

/** Le voci di ogni giorno del periodo (quelle di più giorni stanno in ognuno). */
export function byDay(occs: Occurrence[], from: string, to: string): Record<string, Occurrence[]> {
  const out: Record<string, Occurrence[]> = {};
  for (const o of occs) {
    let last = dayOf(o.end);
    if (!o.allDay && last > dayOf(o.start) && minuteOfDay(o.end) === 0) last = addDays(last, -1);
    for (let d = dayOf(o.start) < from ? from : dayOf(o.start); d <= last && d < to; d = addDays(d, 1)) (out[d] ??= []).push(o);
  }
  return out;
}

export function MonthView({
  day,
  todayStr,
  items,
  version,
  pick,
  openDay,
  swipe,
  compact,
  diary,
}: {
  day: string;
  todayStr: string;
  items: Map<string, Item>;
  version: number;
  pick: (d: string) => void;
  openDay?: (d: string) => void;
  swipe: (dir: 1 | -1) => void;
  compact?: boolean;
  /** i giorni con il diario scritto: un puntino in alto a destra */
  diary?: Set<string>;
}) {
  const first = firstOfMonth(day);
  const start = mondayOf(first);
  const rows = Math.ceil((weekday(first) - 1 + Temporal.PlainDate.from(first).daysInMonth) / 7);
  const end = addDays(start, rows * 7);
  const per = useMemo(() => byDay(occurrences(items.values(), start, end), start, end), [version, start, end]); // eslint-disable-line react-hooks/exhaustive-deps
  const down = useRef<{ x: number; y: number } | null>(null);
  const max = compact ? 0 : 3;

  return (
    <div
      className={`mv${compact ? " compact" : ""}`}
      onPointerDown={(e) => (down.current = { x: e.clientX, y: e.clientY })}
      onPointerUp={(e) => {
        const s = down.current;
        down.current = null;
        if (s && Math.abs(e.clientX - s.x) > 50 && Math.abs(e.clientX - s.x) > Math.abs(e.clientY - s.y) * 1.5) swipe(e.clientX < s.x ? 1 : -1);
      }}
    >
      <div className="mv-names">
        {NAMES.map((n) => (
          <span key={n}>{n}</span>
        ))}
      </div>
      <div className="mv-grid" style={{ gridTemplateRows: `repeat(${rows}, 1fr)` }}>
        {Array.from({ length: rows * 7 }, (_, i) => {
          const d = addDays(start, i);
          const list = (per[d] ?? []).filter((o) => !(o.kind === "task" && o.done));
          const kinds = [...new Set(list.map((o) => o.kind))].slice(0, 3) as Kind[];
          return (
            <button
              key={d}
              className={`mv-cell${d === day ? " sel" : ""}${d === todayStr ? " today" : ""}${d.slice(0, 7) !== first.slice(0, 7) ? " out" : ""}`}
              onClick={() => (d === day && openDay ? openDay(d) : pick(d))}
              aria-label={d}
              aria-current={d === day ? "date" : undefined}
            >
              {diary?.has(d) && <i className="mv-diary" aria-hidden />}
              <span className="mv-num">{Number(d.slice(8))}</span>
              {compact ? (
                <span className="ag-dots">
                  {kinds.map((k) => (
                    <i key={k} className={`k-${k}`} />
                  ))}
                </span>
              ) : (
                <>
                  {list.slice(0, list.length > max ? max - 1 : max).map((o) => (
                    <span key={o.id + o.key} className={`mv-chip k-${o.kind}`}>
                      {o.title}
                    </span>
                  ))}
                  {list.length > max && <span className="mv-chip-more">+{list.length - max + 1}</span>}
                </>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
