// Oggi nella Plancia: l'agenda di sempre (agenda/store.ts) in tre colonne da
// telefono girato. Le ore di oggi con la linea di adesso, le cose da fare da spuntare (si aggiungono anche a voce,
// così la tastiera non copre mezzo schermo) e i prossimi tre giorni. Un tocco apre la scheda di sempre.
import { useEffect, useMemo, useState } from "react";
import { onCell } from "../bridge";
import { isTablet } from "../platform";
import { Icon } from "../icons";
import { useToast } from "../ui";
import { addDays, dayOf, newId, nowLocal, occurrences, overdue, relDay, setDone, timeOf, today, undated, type Item, type Kind, type Occurrence } from "../agenda/core";
import { agendaStore, useAgenda } from "../agenda/store";
import { KIND_ICON } from "../agenda/rows";
import { ItemSheet } from "../agenda/ItemSheet";
import { useDictation } from "../agenda/dictation";
import "../styles/agenda.css";

/** quante voci per ogni giorno prossimo: le altre si contano */
const DAY_ROWS = isTablet ? 9 : 5;

type Open = { item?: Item; occ?: Occurrence; kind?: Kind } | null;

const asOcc = (it: Item, d: string): Occurrence => ({ id: it.id, key: "", kind: it.kind, title: it.title, notes: it.notes, start: d, end: d, allDay: true, done: it.done, recurring: false, item: it });
const dayName = (d: string, ref: string) => {
  const r = relDay(d, ref);
  return /^\d/.test(r) ? new Date(`${d}T12:00`).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "short" }) : r;
};

export function TodayView() {
  const toast = useToast();
  const { items, version } = useAgenda();
  const [now, setNow] = useState(nowLocal());
  const [open, setOpen] = useState<Open>(null);
  const day = dayOf(now);

  useEffect(() => {
    void agendaStore.sync();
    const tick = setInterval(() => setNow(nowLocal()), 30_000);
    const poll = setInterval(() => document.visibilityState === "visible" && void agendaStore.sync(), 20_000);
    const off = onCell("resume", () => (setNow(nowLocal()), void agendaStore.sync()));
    return () => {
      clearInterval(tick);
      clearInterval(poll);
      off();
    };
  }, []);

  const { timed, todo, next } = useMemo(() => {
    const all = [...items.values()];
    const occs = occurrences(all, day, addDays(day, 1));
    const late = overdue(all, day);
    const loose = undated(all).map((it) => asOcc(it, day));
    const nextDays = [1, 2, 3].map((n) => {
      const d = addDays(day, n);
      // solo quello che comincia quel giorno: la call che finisce dopo mezzanotte resta in quello prima
      return { d, occs: occurrences(all, d, addDays(d, 1)).filter((o) => dayOf(o.start) === d) };
    });
    return {
      timed: occs.filter((o) => o.kind !== "task"),
      todo: [...late.map((o) => ({ o, late: true })), ...occs.filter((o) => o.kind === "task").map((o) => ({ o, late: false })), ...loose.map((o) => ({ o, late: false }))],
      next: nextDays,
    };
  }, [items, version, day]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (o: Occurrence) => {
    navigator.vibrate?.(10);
    agendaStore.put(setDone(o.item, o.key, !o.done));
  };
  const dict = useDictation(
    (text) => {
      const title = text.trim().replace(/[.!]+$/, "");
      if (!title) return;
      const t = Date.now();
      agendaStore.put({ id: newId(), kind: "task", title: title.charAt(0).toUpperCase() + title.slice(1), start: day, created: t, updated: t });
      toast(`Da fare oggi: ${title}`);
    },
    (m) => toast(m, true),
  );
  const left = todo.filter((r) => !r.o.done).length;
  // la linea di adesso va prima della prima voce non ancora finita
  const nowAt = timed.findIndex((o) => !o.allDay && o.end > now);

  return (
    <div className="td-view">
      <section className="td-col">
        <header className="td-head">
          <b>Oggi</b>
          <span>{new Date(`${day}T12:00`).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })}</span>
          <button className="td-add" onClick={() => setOpen({ kind: "event" })} aria-label="Nuovo evento">
            <Icon name="plus" size={18} />
          </button>
        </header>
        <div className="td-list">
          {!timed.length && <p className="td-empty">Niente in agenda oggi.</p>}
          {timed.map((o, i) => (
            <div key={`${o.id}:${o.key}`}>
              {i === nowAt && <NowMark now={now} />}
              <button className={`td-row k-${o.kind}${!o.allDay && o.end <= now ? " past" : ""}`} onClick={() => setOpen({ item: o.item, occ: o })}>
                <span className="td-time">
                  {o.allDay ? "giorno" : timeOf(o.start)}
                  {!o.allDay && o.end > o.start && dayOf(o.end) === day && <small>{timeOf(o.end)}</small>}
                </span>
                <span className="td-body">
                  <span className="td-title">
                    <Icon name={KIND_ICON[o.kind]} size={14} />
                    {o.title}
                  </span>
                  {(o.place || o.item.people?.length) && <small>{[o.place, o.item.people?.join(", ")].filter(Boolean).join(" · ")}</small>}
                </span>
              </button>
            </div>
          ))}
          {timed.length > 0 && nowAt === -1 && <NowMark now={now} />}
        </div>
      </section>

      <section className="td-col">
        <header className="td-head">
          <b>Da fare</b>
          <span>{left ? `${left} da fare` : "tutto fatto"}</span>
          <button className={`td-add mic${dict.state !== "idle" ? ` ${dict.state}` : ""}`} onClick={() => void dict.toggle()} aria-label={dict.state === "recording" ? "Fine: aggiungi" : "Aggiungi a voce"}>
            {dict.state === "transcribing" ? <i className="td-spin" /> : <Icon name={dict.state === "recording" ? "check" : "mic"} size={18} />}
          </button>
          <button className="td-add" onClick={() => setOpen({ kind: "task" })} aria-label="Nuova cosa da fare">
            <Icon name="plus" size={18} />
          </button>
        </header>
        {dict.state === "recording" && (
          <div className="td-rec">
            <span className="rec-dot" />
            Parla, poi tocca ✓ · {dict.secs}s
          </div>
        )}
        <div className="td-list">
          {!todo.length && <p className="td-empty">Niente da fare. Tocca il microfono per aggiungere qualcosa a voce.</p>}
          {todo.map(({ o, late }) => (
            <div key={`${o.id}:${o.key}`} className={`td-task${o.done ? " done" : ""}`}>
              <button className="dk-check" role="checkbox" aria-checked={!!o.done} aria-label={o.done ? `Riapri ${o.title}` : `Fatto: ${o.title}`} onClick={() => toggle(o)}>
                {o.done && <Icon name="check" size={14} />}
              </button>
              <button className="td-task-body" onClick={() => setOpen({ item: o.item, occ: o.key || o.item.start ? o : undefined })}>
                <span className="td-title">{o.title}</span>
                {(late || (!o.allDay && timeOf(o.start)) || o.item.due) && (
                  <small className={late ? "late" : ""}>{[late ? `da ${relDay(dayOf(o.start), day)}` : "", !o.allDay ? timeOf(o.start) : "", o.item.due ? `scade ${relDay(o.item.due, day)}` : ""].filter(Boolean).join(" · ")}</small>
                )}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="td-col td-next">
        <header className="td-head">
          <b>Prossimi giorni</b>
        </header>
        <div className="td-list">
          {next.map(({ d, occs }) => (
            <div key={d} className="td-day">
              <span className="td-day-name">{dayName(d, day)}</span>
              {!occs.length && <span className="td-day-empty">libero</span>}
              {occs.slice(0, DAY_ROWS).map((o) => (
                <button key={`${o.id}:${o.key}`} className={`td-mini k-${o.kind}${o.done ? " done" : ""}`} onClick={() => setOpen({ item: o.item, occ: o })}>
                  <span className="td-time">{o.allDay ? "" : timeOf(o.start)}</span>
                  <Icon name={KIND_ICON[o.kind]} size={12} />
                  <span className="td-title">{o.title}</span>
                </button>
              ))}
              {occs.length > DAY_ROWS && <span className="td-day-empty">e altre {occs.length - DAY_ROWS}</span>}
            </div>
          ))}
        </div>
      </section>

      {open && <ItemSheet item={open.item} occ={open.occ} day={day} kind={open.kind ?? "task"} onClose={() => setOpen(null)} onSaved={(m) => toast(m)} />}
    </div>
  );
}

function NowMark({ now }: { now: string }) {
  return (
    <div className="td-now" role="separator" aria-label={`Adesso, ${timeOf(now)}`}>
      <span>{timeOf(now)}</span>
    </div>
  );
}
