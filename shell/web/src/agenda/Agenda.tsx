// Agenda: cinque viste dello stesso calendario, come in Google Calendar.
// - Lista: i giorni uno dopo l'altro, con ritardi e senza data in cima.
// - Giorno, 3 giorni, Settimana: griglia a ore; si tocca il vuoto per creare, si tiene premuto un blocco per spostarlo.
// - Mese: le voci nelle caselle e, sotto, la giornata scelta.
// Il titolo (il mese) apre un calendarietto per saltare a un giorno. In fondo c'è sempre l'aggiunta veloce.
import { useEffect, useMemo, useState } from "react";
import type { View } from "../App";
import { onCell } from "../bridge";
import { Icon } from "../icons";
import { ActionSheet, Sheet, useToast } from "../ui";
import {
  addDays,
  addMinutes,
  addMonths,
  capitalize,
  dayOf,
  fmtDay,
  fmtMonth,
  fmtRange,
  mondayOf,
  nowLocal,
  occurrences,
  overdue,
  relDay,
  setDone,
  timeOf,
  today,
  undated,
  type Item,
  type Kind,
  type Occurrence,
} from "./core";
import { onlyThisMakesSense, reschedule, type Scope } from "./edit";
import { ItemSheet } from "./ItemSheet";
import { ListView } from "./ListView";
import { MonthView } from "./MonthView";
import { DaySections, OccRow, PostponeSheet, QuickAdd, Undated, WeekStrip, type RowHandlers } from "./rows";
import { agendaStore, useAgenda } from "./store";
import { DiaryRow } from "./Diary";
import { diaryStore, useDiary } from "./diaryStore";
import { TimeGrid, type Change } from "./TimeGrid";
import "../styles/agenda.css";

type Mode = "list" | "day" | "3day" | "week" | "month";
const MODES: [Mode, string][] = [
  ["list", "Lista"],
  ["day", "Giorno"],
  ["3day", "3 giorni"],
  ["week", "Settimana"],
  ["month", "Mese"],
];
const MODE_KEY = "cell.agenda.view";

function savedMode(): Mode {
  try {
    const m = localStorage.getItem(MODE_KEY);
    return MODES.some(([id]) => id === m) ? (m as Mode) : "day";
  } catch {
    return "day";
  }
}

type Editing = { item?: Item; occ?: Occurrence; at?: string; kind?: Kind } | null;

export function Agenda({ date, back, go }: { date?: string; back: () => void; go: (v: View) => void }) {
  const toast = useToast();
  const { items, version, state } = useAgenda();
  const { pages: diary, version: diaryVersion } = useDiary();
  const [mode, setModeState] = useState<Mode>(savedMode);
  const [day, setDay] = useState(date ?? today());
  const [now, setNow] = useState(nowLocal());
  const [editing, setEditing] = useState<Editing>(null);
  const [postponing, setPostponing] = useState<Occurrence | null>(null);
  const [moving, setMoving] = useState<{ o: Occurrence; c: Change } | null>(null);
  const [picking, setPicking] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const todayStr = dayOf(now);

  useEffect(() => setDay(date ?? today()), [date]);
  // l'ora di adesso e "oggi" si aggiornano da sole; la copia si risincronizza ogni tanto e al ritorno su Cell
  useEffect(() => {
    const both = () => {
      void agendaStore.sync();
      void diaryStore.sync();
    };
    both();
    const tick = setInterval(() => setNow(nowLocal()), 30_000);
    const poll = setInterval(() => document.visibilityState === "visible" && both(), 20_000);
    const off = onCell("resume", () => {
      setNow(nowLocal());
      both();
    });
    return () => {
      clearInterval(tick);
      clearInterval(poll);
      off();
    };
  }, []);

  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      // solo comodità: senza, si riparte da Giorno
    }
  };
  const pick = (d: string) => {
    setDay(d);
    // stessa schermata, un altro giorno: l'indirizzo cambia senza aggiungere passi a Indietro
    history.replaceState(history.state, "", d === today() ? "#/agenda" : `#/agenda/${d}`);
  };

  // i giorni che si vedono
  const days = useMemo(() => {
    if (mode === "day") return [day];
    if (mode === "3day") return [day, addDays(day, 1), addDays(day, 2)];
    if (mode === "week") return Array.from({ length: 7 }, (_, i) => addDays(mondayOf(day), i));
    return [];
  }, [mode, day]);
  const step = mode === "3day" ? 3 : mode === "week" ? 7 : 1;
  const swipe = (dir: 1 | -1) => pick(mode === "month" ? addMonths(day, dir) : addDays(day, dir * step));

  const gridOccs = useMemo(() => (days.length ? occurrences(items.values(), days[0], addDays(days[days.length - 1], 1)) : []), [version, days]); // eslint-disable-line react-hooks/exhaustive-deps
  const week = useMemo(() => {
    if (mode !== "day") return {};
    const monday = mondayOf(day);
    const kinds: Record<string, Set<Kind>> = {};
    for (const o of occurrences(items.values(), monday, addDays(monday, 7))) {
      for (let d = dayOf(o.start); d <= dayOf(o.end) && d < addDays(monday, 7); d = addDays(d, 1)) if (d >= monday) (kinds[d] ??= new Set()).add(o.kind);
    }
    return kinds;
  }, [version, mode, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const written = useMemo(() => new Set([...diary.values()].filter((p) => p.text.trim() || p.mood != null).map((p) => p.date)), [diaryVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const openDiary = (d: string) => go({ name: "diary", date: d === todayStr ? undefined : d });
  const diaryRow = (d: string) => <DiaryRow day={d} todayStr={todayStr} page={diary.get(d)} open={() => openDiary(d)} />;
  const monthDay = useMemo(() => (mode === "month" ? occurrences(items.values(), day, addDays(day, 1)) : []), [version, mode, day]); // eslint-disable-line react-hooks/exhaustive-deps
  // nelle griglie i task in ritardo e senza data non hanno posto: un bottone li raccoglie
  const late = useMemo(() => overdue(items.values(), todayStr), [version, todayStr]); // eslint-disable-line react-hooks/exhaustive-deps
  const loose = useMemo(() => undated(items.values()).filter((i) => !i.done), [version]); // eslint-disable-line react-hooks/exhaustive-deps

  const h: RowHandlers = {
    open: (o) => setEditing({ item: o.item, occ: o }),
    toggle: (o) => {
      agendaStore.put(setDone(o.item, o.key, !o.done));
      if (!o.done) toast(`Fatto: ${o.title}`);
    },
    postpone: (o) => setPostponing(o),
  };
  const applyMove = (o: Occurrence, c: Change, scope: Scope) => {
    agendaStore.put(...reschedule(o, c, scope));
    toast(c.duration != null && c.start === o.start ? `Finisce alle ${timeOf(addMinutes(c.start, c.duration))}` : `Spostato: ${relDay(c.start, todayStr)} ${timeOf(c.start)}`);
  };
  const move = (o: Occurrence, c: Change) => (o.recurring ? setMoving({ o, c }) : applyMove(o, c, "all"));

  const first = days[0] ?? day;
  const title = capitalize(fmtMonth(first));
  const meta =
    mode === "day" ? fmtDay(day) : mode === "3day" || mode === "week" ? fmtRange(days[0], days[days.length - 1]) : mode === "list" ? (day === todayStr ? "da oggi" : `da ${fmtDay(day)}`) : "";
  const inView = mode === "month" ? day.slice(0, 7) === todayStr.slice(0, 7) : mode === "list" ? day === todayStr : days.includes(todayStr);

  return (
    <>
      <header className="session-head ag-head">
        <button className="back" onClick={back} aria-label="Indietro">
          <Icon name="back" size={22} />
        </button>
        <button className="session-head-body ag-title-btn" onClick={() => setPicking(true)} aria-label="Scegli il giorno">
          <span className="session-title">
            {title} <Icon name="down" size={16} />
          </span>
          <span className="session-meta">
            {meta}
            {state.status === "offline" ? " · Mac non raggiungibile" : ""}
          </span>
        </button>
        {!inView && (
          <button className="chip ag-today" onClick={() => pick(todayStr)}>
            Oggi
          </button>
        )}
        <button className="icon-btn small ag-diary-btn" onClick={() => openDiary(day)} aria-label={`Diario di ${relDay(day, todayStr)}`}>
          <Icon name="book" size={18} />
        </button>
      </header>

      <div className="ag-modes" role="tablist" aria-label="Vista">
        {MODES.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={mode === id} className={mode === id ? "on" : ""} onClick={() => setMode(id)}>
            {label}
          </button>
        ))}
      </div>

      {mode === "day" && <WeekStrip monday={mondayOf(day)} day={day} todayStr={todayStr} kinds={week} diary={written} pick={pick} />}
      {state.error && state.status !== "offline" && <div className="banner">{state.error}</div>}
      {days.length > 0 && days.includes(todayStr) && (late.length > 0 || loose.length > 0) && (
        <button className="ag-taskbar" onClick={() => setTasksOpen(true)}>
          <Icon name="checkSquare" size={14} />
          {[late.length ? `${late.length} in ritardo` : "", loose.length ? `${loose.length} senza data` : ""].filter(Boolean).join(" · ")}
          <Icon name="right" size={14} />
        </button>
      )}

      {mode === "list" && (
        <main className="scroll ag-day">
          <ListView from={day} todayStr={todayStr} now={now} items={items} version={version} h={h} openItem={(it) => setEditing({ item: it })} after={(d) => (d <= todayStr ? diaryRow(d) : null)} />
        </main>
      )}
      {days.length > 0 && (
        <TimeGrid
          key={mode}
          days={days}
          occs={gridOccs}
          now={now}
          open={h.open}
          toggle={h.toggle}
          create={(at) => setEditing({ at })}
          move={move}
          swipe={swipe}
          pickDay={(d) => {
            pick(d);
            setMode("day");
          }}
        />
      )}
      {mode === "month" && (
        <main className="scroll ag-day">
          <MonthView
            day={day}
            todayStr={todayStr}
            items={items}
            version={version}
            pick={pick}
            swipe={swipe}
            diary={written}
            openDay={(d) => {
              pick(d);
              setMode("day");
            }}
          />
          <div className={`ag-day-head${day === todayStr ? " today" : ""}`}>{capitalize(relDay(day, todayStr) === "oggi" ? `oggi · ${fmtDay(day)}` : fmtDay(day))}</div>
          {monthDay.length ? <DaySections occs={monthDay} day={day} now={now} h={h} /> : <div className="ag-nothing">Niente in programma · tocca di nuovo il giorno per aprirlo</div>}
          {diaryRow(day)}
        </main>
      )}

      <QuickAdd day={day} todayStr={todayStr} pending={state.status === "offline" ? agendaStore.pendingCount : 0} onNew={() => setEditing({})} />

      {editing && <ItemSheet item={editing.item} occ={editing.occ} at={editing.at} kind={editing.kind} day={day} onClose={() => setEditing(null)} onSaved={(m) => toast(m)} />}
      {postponing && <PostponeSheet o={postponing} todayStr={todayStr} now={now} onClose={() => setPostponing(null)} onDone={(m) => toast(m)} />}
      {moving && (
        <ActionSheet
          title={`Si ripete: cosa sposto?`}
          subtitle={moving.o.title}
          onClose={() => setMoving(null)}
          actions={[
            { label: "Solo questa volta", onPick: () => applyMove(moving.o, moving.c, "this") },
            { label: "Questa e le successive", hidden: onlyThisMakesSense(moving.o, moving.c.start), onPick: () => applyMove(moving.o, moving.c, "following") },
            { label: "Tutte", hidden: onlyThisMakesSense(moving.o, moving.c.start), onPick: () => applyMove(moving.o, moving.c, "all") },
          ]}
        />
      )}
      {picking && <DatePicker day={day} todayStr={todayStr} items={items} version={version} diary={written} onPick={pick} onClose={() => setPicking(false)} />}
      {tasksOpen && (
        <Sheet title="Da fare" onClose={() => setTasksOpen(false)}>
          <div className="ag-sheet-list">
            {late.length > 0 && <div className="ag-sub-title ag-late">In ritardo</div>}
            {late.map((o) => (
              <OccRow key={o.id + o.key} o={o} now={now} late open={() => (setTasksOpen(false), h.open(o))} toggle={() => h.toggle(o)} postpone={() => h.postpone(o)} />
            ))}
            {loose.length > 0 && <Undated items={loose} open={(it) => (setTasksOpen(false), setEditing({ item: it }))} startOpen />}
          </div>
        </Sheet>
      )}
    </>
  );
}

/** Il calendarietto per saltare a un giorno: un mese per volta, con i puntini dove c'è qualcosa. */
function DatePicker({
  day,
  todayStr,
  items,
  version,
  diary,
  onPick,
  onClose,
}: {
  day: string;
  todayStr: string;
  items: Map<string, Item>;
  version: number;
  diary: Set<string>;
  onPick: (d: string) => void;
  onClose: () => void;
}) {
  const [month, setMonth] = useState(day);
  const go = (d: string) => {
    onPick(d);
    onClose();
  };
  return (
    <Sheet onClose={onClose}>
      <div className="ag-picker-head">
        <button className="icon-btn small" onClick={() => setMonth(addMonths(month, -1))} aria-label="Mese prima">
          <Icon name="back" size={18} />
        </button>
        <b>{capitalize(fmtMonth(month))}</b>
        <button className="icon-btn small" onClick={() => setMonth(addMonths(month, 1))} aria-label="Mese dopo">
          <Icon name="right" size={18} />
        </button>
      </div>
      <MonthView day={month.slice(0, 7) === day.slice(0, 7) ? day : `${month.slice(0, 7)}-01`} todayStr={todayStr} items={items} version={version} pick={go} swipe={(dir) => setMonth(addMonths(month, dir))} diary={diary} compact />
      <div className="sheet-row">
        <button className="btn" onClick={() => go(todayStr)}>
          Oggi
        </button>
        <button className="btn" onClick={() => go(addDays(todayStr, 1))}>
          Domani
        </button>
      </div>
    </Sheet>
  );
}
