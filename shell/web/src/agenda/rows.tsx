// I pezzi della giornata, usati da tutte le viste: righe delle voci, riga di adesso, settimana, task senza data,
// posticipa, aggiunta veloce, e le sezioni di un giorno (DaySections).
import { useRef, useState, type FormEvent } from "react";
import { Icon, type IconName } from "../icons";
import { ActionSheet, IconButton, useToast } from "../ui";
import {
  addDays,
  addMinutes,
  dayOf,
  fmtDay,
  fmtWeekdayShort,
  isDate,
  newId,
  patchOccurrence,
  relDay,
  setDone,
  timeOf,
  weekday,
  type Item,
  type Kind,
  type Occurrence,
} from "./core";
import { agendaStore } from "./store";

export const KIND_ICON: Record<Kind, IconName> = { event: "calendar", call: "phone", task: "checkSquare", prompt: "spark", note: "note" };

export type RowHandlers = { open: (o: Occurrence) => void; toggle: (o: Occurrence) => void; postpone: (o: Occurrence) => void };

/** Un giorno in righe: tutto il giorno, poi per ora (con la riga di adesso), i task, le note. */
export function DaySections({ occs, day, now, h, late = [] }: { occs: Occurrence[]; day: string; now: string; h: RowHandlers; late?: Occurrence[] }) {
  const allDay = occs.filter((o) => o.allDay && o.kind !== "task" && o.kind !== "note");
  const timed = occs.filter((o) => !o.allDay && o.kind !== "note");
  const tasks = occs.filter((o) => o.allDay && o.kind === "task").sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0));
  const notes = occs.filter((o) => o.kind === "note");
  const nowAt = day === dayOf(now) ? timed.findIndex((o) => o.start > now) : -2;
  return (
    <>
      {allDay.length > 0 && (
        <div className="ag-allday">
          {allDay.map((o) => (
            <button key={o.id + o.key} className={`ag-pill k-${o.kind}`} onClick={() => h.open(o)}>
              <Icon name={KIND_ICON[o.kind]} size={14} />
              <span>{o.title}</span>
            </button>
          ))}
        </div>
      )}
      {timed.map((o, i) => (
        <div key={o.id + o.key}>
          {i === nowAt && <NowLine now={now} />}
          <OccRow o={o} now={now} open={() => h.open(o)} toggle={() => h.toggle(o)} postpone={() => h.postpone(o)} />
        </div>
      ))}
      {nowAt === -1 && timed.length > 0 && <NowLine now={now} />}
      {(tasks.length > 0 || late.length > 0) && (
        <div className="ag-sub">
          {late.length > 0 && <div className="ag-sub-title ag-late">{late.length === 1 ? "1 in ritardo" : `${late.length} in ritardo`}</div>}
          {[...late, ...tasks].map((o) => (
            <OccRow key={o.id + o.key} o={o} now={now} late={dayOf(o.start) < day} open={() => h.open(o)} toggle={() => h.toggle(o)} postpone={() => h.postpone(o)} />
          ))}
        </div>
      )}
      {notes.map((o) => (
        <button key={o.id + o.key} className="ag-note" onClick={() => h.open(o)}>
          {o.title && <b>{o.title}</b>}
          {o.notes && <span>{o.notes}</span>}
        </button>
      ))}
    </>
  );
}

export function WeekStrip({ monday, day, todayStr, kinds, diary, pick }: { monday: string; day: string; todayStr: string; kinds: Record<string, Set<Kind>>; diary?: Set<string>; pick: (d: string) => void }) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  // si sfoglia di lato: una settimana per volta, lo stesso giorno della settimana
  const end = (x: number, y: number) => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    const dx = x - s.x;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(y - s.y)) pick(addDays(day, dx < 0 ? 7 : -7));
  };
  return (
    <div className="ag-week" onPointerDown={(e) => (start.current = { x: e.clientX, y: e.clientY })} onPointerUp={(e) => end(e.clientX, e.clientY)} onPointerCancel={() => (start.current = null)}>
      <div className="ag-days">
        {days.map((d) => {
          const k = kinds[d];
          return (
            <button key={d} className={`ag-wd${d === day ? " sel" : ""}${d === todayStr ? " today" : ""}${weekday(d) > 5 ? " we" : ""}`} onClick={() => pick(d)} aria-label={fmtDay(d)} aria-current={d === day ? "date" : undefined}>
              {diary?.has(d) && <i className="ag-diary" aria-hidden />}
              <span className="ag-wd-name">{fmtWeekdayShort(d)}</span>
              <span className="ag-wd-num">{Number(d.slice(8))}</span>
              <span className="ag-dots">
                {k &&
                  [...k].slice(0, 3).map((kind) => (
                    <i key={kind} className={`k-${kind}`} />
                  ))}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function NowLine({ now }: { now: string }) {
  return (
    <div className="ag-now" role="separator">
      <span>{timeOf(now)}</span>
    </div>
  );
}

export function OccRow({ o, now, late, open, toggle, postpone }: { o: Occurrence; now: string; late?: boolean; open: () => void; toggle: () => void; postpone: () => void }) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const swiping = useRef(false);
  const task = o.kind === "task";
  const past = !o.allDay && o.end <= now && !task;
  // task: a destra = fatto, a sinistra = posticipa (come in Things)
  const end = () => {
    if (dx > 80) toggle();
    else if (dx < -80) postpone();
    setDx(0);
    start.current = null;
  };
  const meta = [
    late ? `${relDay(o.start)}` : "",
    o.item.due ? `scade ${relDay(o.item.due)}` : "",
    o.place ?? "",
    o.item.people?.join(", ") ?? "",
  ].filter(Boolean);
  return (
    <div
      className={`ag-row k-${o.kind}${o.done ? " done" : ""}${past ? " past" : ""}${dx > 80 ? " will-done" : dx < -80 ? " will-later" : ""}`}
      style={dx ? { transform: `translateX(${dx}px)` } : undefined}
      onPointerDown={(e) => {
        if (!task) return;
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        swiping.current = false;
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (!s) return;
        const mx = e.clientX - s.x;
        if (!swiping.current && Math.abs(mx) > 14 && Math.abs(mx) > Math.abs(e.clientY - s.y) * 1.5) {
          swiping.current = true;
          (e.currentTarget as HTMLElement).setPointerCapture(s.id);
        }
        if (swiping.current) setDx(Math.max(-140, Math.min(140, mx)));
      }}
      onPointerUp={() => (swiping.current ? end() : (start.current = null))}
      onPointerCancel={() => {
        start.current = null;
        setDx(0);
      }}
    >
      {task ? (
        <button className="ag-check" role="checkbox" aria-checked={!!o.done} aria-label={o.done ? "Riapri" : "Fatto"} onClick={toggle}>
          {o.done && <Icon name="check" size={14} />}
        </button>
      ) : (
        <span className="ag-time">
          {o.allDay ? "tutto il giorno" : timeOf(o.start)}
          {!o.allDay && o.end > o.start && <small>{dayOf(o.end) === dayOf(o.start) ? timeOf(o.end) : `${relDay(o.end)} ${timeOf(o.end)}`}</small>}
        </span>
      )}
      <button className="ag-row-body" onClick={() => !swiping.current && open()}>
        <span className="ag-row-title">
          {task && !o.allDay && <span className="ag-row-at">{timeOf(o.start)}</span>}
          <Icon name={KIND_ICON[o.kind]} size={14} />
          <span>{o.title}</span>
          {o.recurring && <Icon name="refresh" size={12} />}
        </span>
        {meta.length > 0 && <span className="ag-row-meta">{meta.join(" · ")}</span>}
      </button>
      {o.kind === "call" && o.link && !past && (
        <a className="chip ag-join" href={o.link} onClick={(e) => e.stopPropagation()}>
          Entra
        </a>
      )}
    </div>
  );
}

export function Undated({ items, open, startOpen = false }: { items: Item[]; open: (it: Item) => void; startOpen?: boolean }) {
  const [shown, setShown] = useState(startOpen);
  const openCount = items.filter((i) => !i.done).length;
  return (
    <section className="ag-section">
      <button className="ag-section-title ag-fold" onClick={() => setShown((s) => !s)} aria-expanded={shown}>
        <Icon name={shown ? "down" : "right"} size={14} /> Senza data · {openCount}
      </button>
      {shown &&
        items.map((it) => (
          <div key={it.id} className={`ag-row k-task${it.done ? " done" : ""}`}>
            <button className="ag-check" role="checkbox" aria-checked={!!it.done} aria-label={it.done ? "Riapri" : "Fatto"} onClick={() => agendaStore.put(setDone(it, "", !it.done))}>
              {it.done && <Icon name="check" size={14} />}
            </button>
            <button className="ag-row-body" onClick={() => open(it)}>
              <span className="ag-row-title">
                <span>{it.title}</span>
              </span>
              {it.due && <span className="ag-row-meta">scade {relDay(it.due)}</span>}
            </button>
          </div>
        ))}
    </section>
  );
}

export function PostponeSheet({ o, todayStr, now, onClose, onDone }: { o: Occurrence; todayStr: string; now: string; onClose: () => void; onDone: (m: string) => void }) {
  const time = isDate(o.start) ? "" : `T${timeOf(o.start)}`;
  const to = (start: string | undefined, msg: string) => () => {
    agendaStore.put(patchOccurrence(o.item, o.key, { start }));
    onDone(msg);
  };
  const nextMonday = addDays(todayStr, 8 - weekday(todayStr));
  const tonight = `${todayStr}T20:00`;
  return (
    <ActionSheet
      title={`Posticipa: ${o.title}`}
      onClose={onClose}
      actions={[
        { label: "Fra un'ora", hidden: isDate(o.start) && o.kind !== "task", onPick: to(roundUp(addMinutes(now, 60)), "Fra un'ora") },
        { label: "Stasera alle 20", hidden: now >= tonight, onPick: to(tonight, "Stasera alle 20") },
        { label: "Domani", onPick: to(`${addDays(todayStr, 1)}${time}`, "Spostato a domani") },
        { label: "Lunedì prossimo", onPick: to(`${nextMonday}${time}`, "Spostato a lunedì") },
        {
          label: "Senza data",
          hint: "lo trovi in fondo a Oggi",
          hidden: o.kind !== "task" || o.recurring,
          onPick: () => {
            const { start: _, ...rest } = o.item;
            agendaStore.put({ ...rest, updated: Date.now() });
            onDone("Spostato in Senza data");
          },
        },
      ]}
    />
  );
}

/** Arrotonda ai 5 minuti dopo: 15:02 → 15:05. */
export function roundUp(dt: string): string {
  const m = Number(dt.slice(14, 16));
  return m % 5 ? addMinutes(dt, 5 - (m % 5)) : dt;
}

export function QuickAdd({ day, todayStr, pending, onNew }: { day: string; todayStr: string; pending: number; onNew: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const title = text.trim();
    if (!title) return onNew();
    const now = Date.now();
    agendaStore.put({ id: newId(), kind: "task", title, start: day, created: now, updated: now });
    setText("");
    toast(`Da fare ${relDay(day, todayStr)}: ${title}`);
  };
  return (
    // il ＋ sta fuori dal form: un <button> dentro diventerebbe il "submit" di Invio e aprirebbe il modulo
    <div className="ag-quick">
      {pending > 0 && <div className="ag-pending">{pending === 1 ? "1 modifica aspetta il Mac" : `${pending} modifiche aspettano il Mac`}</div>}
      <form onSubmit={submit}>
        <input className="field" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Da fare ${relDay(day, todayStr)}…`} enterKeyHint="done" aria-label="Aggiungi un task" />
      </form>
      <IconButton icon="plus" label="Nuova voce" accent onClick={onNew} />
    </div>
  );
}
