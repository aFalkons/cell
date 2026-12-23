// La lista: i giorni uno dopo l'altro da quello scelto in avanti (la vista "Programma" di Google Calendar).
// In cima, se si parte da oggi, i task in ritardo e quelli senza data. Si mostrano solo i giorni con qualcosa,
// più oggi e il giorno di partenza.
import { useMemo, useState, type ReactNode } from "react";
import { addDays, fmtDay, occurrences, overdue, relDay, undated, type Item } from "./core";
import { byDay } from "./MonthView";
import { DaySections, OccRow, Undated, type RowHandlers } from "./rows";

export function ListView({
  from,
  todayStr,
  now,
  items,
  version,
  h,
  openItem,
  after,
}: {
  from: string;
  todayStr: string;
  now: string;
  items: Map<string, Item>;
  version: number;
  h: RowHandlers;
  openItem: (it: Item) => void;
  /** cosa mettere in fondo a un giorno (la riga del diario) */
  after?: (day: string) => ReactNode;
}) {
  const [count, setCount] = useState(30);
  const to = addDays(from, count);
  const per = useMemo(() => byDay(occurrences(items.values(), from, to), from, to), [version, from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  const late = useMemo(() => (from <= todayStr ? overdue(items.values(), todayStr) : []), [version, from, todayStr]); // eslint-disable-line react-hooks/exhaustive-deps
  const loose = useMemo(() => (from <= todayStr ? undated(items.values()) : []), [version, from, todayStr]); // eslint-disable-line react-hooks/exhaustive-deps
  const days = Array.from({ length: count }, (_, i) => addDays(from, i)).filter((d) => per[d]?.length || d === todayStr || d === from);

  return (
    <>
      {late.length > 0 && (
        <section className="ag-list-day">
          <div className="ag-day-head ag-late">In ritardo · {late.length}</div>
          {late.map((o) => (
            <OccRow key={o.id + o.key} o={o} now={now} late open={() => h.open(o)} toggle={() => h.toggle(o)} postpone={() => h.postpone(o)} />
          ))}
        </section>
      )}
      {loose.length > 0 && <Undated items={loose} open={openItem} />}
      {days.map((d) => {
        const rel = relDay(d, todayStr);
        return (
          <section key={d} className="ag-list-day">
            <div className={`ag-day-head${d === todayStr ? " today" : ""}`}>
              {rel === "oggi" || rel === "domani" || rel === "ieri" ? `${rel[0].toUpperCase()}${rel.slice(1)} · ${fmtDay(d)}` : fmtDay(d)}
            </div>
            {per[d]?.length ? <DaySections occs={per[d]} day={d} now={now} h={h} /> : <div className="ag-nothing">Niente in programma</div>}
            {after?.(d)}
          </section>
        );
      })}
      <button className="btn more" onClick={() => setCount((c) => c + 30)}>
        Mostra altri 30 giorni
      </button>
    </>
  );
}
