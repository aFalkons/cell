// Il modulo completo di una voce (foglio dal basso): tipo, titolo, giorno e ora, ripetizione, promemoria, dettagli.
// Su una voce che si ripete, Salva ed Elimina chiedono se vale per questa volta, per le successive o per tutte.
import { useState } from "react";
import { Icon } from "../icons";
import { ActionSheet, Sheet } from "../ui";
import {
  KIND_LABEL,
  KINDS,
  REPEAT_LABEL,
  addDays,
  addMinutes,
  dayOf,
  fmtDay,
  fmtDuration,
  isDate,
  localTz,
  newId,
  nowLocal,
  patchOccurrence,
  reminderLabel,
  removeItem,
  repeatOf,
  ruleFor,
  ruleLabel,
  setDone,
  skipOccurrence,
  splitSeries,
  timeOf,
  today,
  untilOf,
  type Item,
  type Kind,
  type Occurrence,
  type Override,
  type Repeat,
} from "./core";
import { shift } from "./edit";
import { agendaStore } from "./store";

type Form = {
  kind: Kind;
  title: string;
  notes: string;
  date: string;
  time: string;
  /** senza ora: tutto il giorno (eventi, call) o un task per quel giorno */
  allDay: boolean;
  /** task senza giorno: va in "Da fare" */
  noDate: boolean;
  duration: number;
  /** ultimo giorno (compreso) per gli eventi di più giorni */
  lastDay: string;
  repeat: Repeat;
  until: string;
  reminders: number[];
  link: string;
  people: string;
  place: string;
  due: string;
};

const DURATIONS = [15, 30, 45, 60, 90, 120];
const REMINDERS = [0, 5, 10, 30, 60, 1440];
const DEFAULT_REMINDERS: Record<Kind, number[]> = { event: [15], call: [10], task: [], prompt: [], note: [] };

/** L'ora piena dopo adesso, se è oggi; altrimenti le 9. */
function nextSlot(day: string): string {
  if (day !== today()) return "09:00";
  const t = nowLocal();
  const h = Number(t.slice(11, 13)) + 1;
  return h > 23 ? "23:00" : `${String(h).padStart(2, "0")}:00`;
}

function fromItem(it: Item | undefined, o: Occurrence | undefined, day: string, kind: Kind, at?: string): Form {
  const start = o?.start ?? it?.start ?? at;
  const k = it?.kind ?? kind;
  const dated = !!start;
  const date = dated ? dayOf(start) : day;
  return {
    kind: k,
    title: o?.title ?? it?.title ?? "",
    notes: o?.notes ?? it?.notes ?? "",
    date,
    time: start && !isDate(start) ? timeOf(start) : nextSlot(day),
    allDay: start && (it || o) ? isDate(start) : k === "task" || k === "note" || (!!at && isDate(at)),
    noDate: !!it && !dated,
    duration: (o && !o.allDay && it?.overrides?.[o.key]?.duration) || it?.duration || 60,
    lastDay: addDays(date, Math.max(1, it?.days ?? 1) - 1),
    repeat: repeatOf(it?.rrule, it?.start ?? date),
    until: untilOf(it?.rrule, it?.tz) ?? "",
    reminders: it ? (it.reminders ?? []) : DEFAULT_REMINDERS[k],
    link: o?.link ?? it?.link ?? "",
    people: it?.people?.join(", ") ?? "",
    place: o?.place ?? it?.place ?? "",
    due: it?.due ?? "",
  };
}

/** Il modulo diventa i campi della voce (tutti: chi salva sceglie quali usare). */
function toFields(f: Form, prev: Item | undefined): Partial<Item> {
  const timed = !f.allDay && f.kind !== "note";
  const start = f.kind === "task" && f.noDate ? undefined : timed ? `${f.date}T${f.time || "09:00"}` : f.date;
  const multi = f.allDay && (f.kind === "event" || f.kind === "call") && f.lastDay > f.date;
  const tz = prev?.tz ?? localTz();
  let rrule: string | undefined;
  if (start && f.repeat === "custom") rrule = prev?.rrule;
  else if (start && f.repeat !== "none") rrule = ruleFor(f.repeat, start, f.until || undefined, tz);
  const title = f.title.trim() || (f.kind === "note" ? f.notes.trim().split("\n")[0].slice(0, 80) : "");
  return {
    kind: f.kind,
    title,
    notes: f.notes.trim() || undefined,
    start,
    tz,
    duration: timed && f.kind !== "task" ? f.duration : undefined,
    days: multi ? Temporal.PlainDate.from(f.date).until(Temporal.PlainDate.from(f.lastDay)).days + 1 : undefined,
    rrule,
    reminders: start && f.reminders.length ? [...f.reminders].sort((a, b) => a - b) : undefined,
    link: f.kind === "call" ? f.link.trim() || undefined : undefined,
    people: f.kind === "call" && f.people.trim() ? f.people.split(",").map((p) => p.trim()).filter(Boolean) : undefined,
    place: f.kind === "event" || f.kind === "call" ? f.place.trim() || undefined : undefined,
    due: f.kind === "task" ? f.due || undefined : undefined,
  };
}

/** Toglie i campi vuoti (così una voce salvata non si porta dietro `undefined`). */
const clean = (it: Item): Item => Object.fromEntries(Object.entries(it).filter(([, v]) => v !== undefined)) as Item;

export function ItemSheet({
  item,
  occ,
  day,
  at,
  kind = "event",
  onClose,
  onSaved,
}: {
  item?: Item;
  occ?: Occurrence;
  day: string;
  /** voce nuova a quest'ora (toccando la griglia) o in questo giorno */
  at?: string;
  kind?: Kind;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}) {
  const [initial] = useState<Form>(() => fromItem(item, occ, day, kind, at));
  const [f, setF] = useState<Form>(initial);
  const [ask, setAsk] = useState<"save" | "delete" | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const recurringOcc = !!item?.rrule && !!occ?.key;
  const fields = toFields(f, item);
  const canSave = !!fields.title;

  const done = (msg: string) => {
    onClose();
    onSaved?.(msg);
  };

  const saveAll = () => {
    const now = Date.now();
    if (!item) {
      agendaStore.put(clean({ id: newId(), created: now, updated: now, ...fields } as Item));
      return done(fields.start ? `Aggiunto: ${fmtDay(fields.start)}` : "Aggiunto in Da fare");
    }
    let next = { ...item, ...fields };
    // "tutte" da una singola volta: lo spostamento di giorno o di ora vale per tutta la serie
    if (recurringOcc && item.start && fields.start && occ && fields.start !== occ.start) {
      next.start = shift(item.start, occ.start, fields.start);
    }
    if (!next.rrule) delete next.overrides;
    next = clean({ ...next, updated: Math.max(now, item.updated + 1) });
    agendaStore.put(next);
    done("Salvato");
  };

  const save = () => (recurringOcc ? setAsk("save") : saveAll());

  // cosa vale per la singola volta (il resto, come ripetizione e promemoria, è della serie)
  const onlyThisOk = recurringOcc && f.kind === initial.kind && f.repeat === initial.repeat && f.until === initial.until && f.reminders.join() === initial.reminders.join() && f.allDay === initial.allDay;
  const saveThis = () => {
    const p: Override = { title: fields.title, notes: fields.notes, start: fields.start, link: fields.link, place: fields.place };
    if (fields.duration != null) p.duration = fields.duration;
    for (const k of Object.keys(p) as (keyof Override)[]) if (p[k] === undefined || (k !== "start" && p[k] === item![k])) delete p[k];
    if (p.start === occ!.key) delete p.start;
    agendaStore.put(patchOccurrence(item!, occ!.key, p));
    done("Salvata questa volta");
  };
  const saveFollowing = () => {
    agendaStore.put(...splitSeries(item!, occ!.key, fields, newId()).map(clean));
    done("Salvate questa e le successive");
  };

  const del = () => {
    if (!item) return onClose();
    if (recurringOcc) return setAsk("delete");
    agendaStore.put(removeItem(item));
    done("Eliminato");
  };

  const toggleDone = () => {
    if (!item) return;
    const isDone = !!(item.rrule ? occ?.done : item.done);
    agendaStore.put(setDone(item, occ?.key ?? "", !isDone));
    done(isDone ? "Riaperto" : "Fatto");
  };

  const timedKinds = f.kind === "event" || f.kind === "call";
  const title = item ? (f.kind === "note" ? "Nota" : `Modifica ${KIND_LABEL[f.kind].toLowerCase()}`) : "Nuova voce";

  return (
    <>
      <Sheet title={title} onClose={onClose}>
        <div className="ag-form">
          <div className="ag-kinds" role="radiogroup" aria-label="Tipo">
            {KINDS.map((k) => (
              <button
                key={k}
                role="radio"
                aria-checked={f.kind === k}
                className={`chip${f.kind === k ? " on" : ""}`}
                onClick={() =>
                  setF((x) => ({
                    ...x,
                    kind: k,
                    allDay: k === "task" || k === "note" ? true : x.kind === "task" || x.kind === "note" ? false : x.allDay,
                    reminders: item ? x.reminders : DEFAULT_REMINDERS[k],
                  }))
                }
              >
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>

          <input
            className="field ag-title"
            placeholder={f.kind === "call" ? "Con chi? (es. Call con Marco)" : f.kind === "note" ? "Titolo (facoltativo)" : "Titolo"}
            value={f.title}
            autoFocus={!item}
            enterKeyHint="done"
            onChange={(e) => set("title", e.target.value)}
          />

          {f.kind === "task" && (
            <label className="ag-toggle">
              <input type="checkbox" checked={f.noDate} onChange={(e) => set("noDate", e.target.checked)} /> Senza data (va in Da fare)
            </label>
          )}

          {!(f.kind === "task" && f.noDate) && (
            <>
              <div className="ag-when">
                <input className="field" type="date" value={f.date} onChange={(e) => e.target.value && setF((x) => ({ ...x, date: e.target.value, lastDay: x.lastDay < e.target.value ? e.target.value : x.lastDay }))} aria-label="Giorno" />
                {!f.allDay && f.kind !== "note" && <input className="field" type="time" value={f.time} onChange={(e) => set("time", e.target.value)} aria-label="Ora" />}
              </div>
              {f.kind !== "note" && (
                <label className="ag-toggle">
                  <input type="checkbox" checked={f.kind === "task" ? !f.allDay : f.allDay} onChange={(e) => set("allDay", f.kind === "task" ? !e.target.checked : e.target.checked)} />{" "}
                  {f.kind === "task" ? "A un'ora precisa" : "Tutto il giorno"}
                </label>
              )}

              {timedKinds && !f.allDay && (
                <>
                  <div className="sheet-label">Durata · finisce alle {timeOf(addMinutes(`${f.date}T${f.time || "09:00"}`, f.duration))}</div>
                  <div className="chips">
                    {DURATIONS.map((m) => (
                      <button key={m} className={`chip${f.duration === m ? " on" : ""}`} onClick={() => set("duration", m)}>
                        {fmtDuration(m)}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {timedKinds && f.allDay && (
                <label className="ag-inline">
                  Fino al
                  <input className="field" type="date" min={f.date} value={f.lastDay} onChange={(e) => e.target.value && set("lastDay", e.target.value)} />
                </label>
              )}

              {f.kind !== "note" && (
                <>
                  <div className="sheet-label">Ripeti</div>
                  <select className="field" value={f.repeat} onChange={(e) => set("repeat", e.target.value as Repeat)} aria-label="Ripeti">
                      {(Object.keys(REPEAT_LABEL) as Repeat[])
                        .filter((r) => r !== "custom" || f.repeat === "custom")
                        .map((r) => (
                          <option key={r} value={r}>
                            {r === "custom" && item?.rrule ? ruleLabel(item.rrule, item.start ?? f.date) : REPEAT_LABEL[r]}
                          </option>
                        ))}
                    </select>
                  {f.repeat !== "none" && f.repeat !== "custom" && (
                    <label className="ag-inline">
                      Fino al
                      <input className="field" type="date" min={f.date} value={f.until} onChange={(e) => set("until", e.target.value)} />
                      {f.until && (
                        <button className="chip" onClick={() => set("until", "")}>
                          Sempre
                        </button>
                      )}
                    </label>
                  )}
                  {fields.rrule && <div className="ag-hint">{ruleLabel(fields.rrule, fields.start ?? f.date)}</div>}

                  <div className="sheet-label">Promemoria</div>
                  <div className="chips">
                    {REMINDERS.map((m) => {
                      const on = f.reminders.includes(m);
                      return (
                        <button key={m} className={`chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => set("reminders", on ? f.reminders.filter((x) => x !== m) : [...f.reminders, m])}>
                          {reminderLabel(m)}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}

          {f.kind === "call" && (
            <>
              <input className="field" type="url" inputMode="url" placeholder="Link (Meet, Zoom, Teams…)" value={f.link} onChange={(e) => set("link", e.target.value)} />
              <input className="field" placeholder="Persone, separate da virgole" value={f.people} onChange={(e) => set("people", e.target.value)} />
            </>
          )}
          {(f.kind === "event" || f.kind === "call") && <input className="field" placeholder="Luogo" value={f.place} onChange={(e) => set("place", e.target.value)} />}
          {f.kind === "task" && (
            <label className="ag-inline">
              Scadenza
              <input className="field" type="date" value={f.due} onChange={(e) => set("due", e.target.value)} />
            </label>
          )}

          <textarea className="field ag-notes" rows={f.kind === "note" ? 6 : 3} placeholder={f.kind === "note" ? "Scrivi qui…" : "Note"} value={f.notes} onChange={(e) => set("notes", e.target.value)} />

          <div className="ag-actions">
            {item && (
              <button className="btn" onClick={del} aria-label="Elimina">
                <Icon name="close" size={16} /> Elimina
              </button>
            )}
            {item?.kind === "task" && (
              <button className="btn" onClick={toggleDone}>
                <Icon name="check" size={16} /> {(item.rrule ? occ?.done : item.done) ? "Riapri" : "Fatto"}
              </button>
            )}
            <button className="btn primary" disabled={!canSave} onClick={save}>
              Salva
            </button>
          </div>
        </div>
      </Sheet>

      {ask === "save" && (
        <ActionSheet
          title="Si ripete: cosa cambio?"
          onClose={() => setAsk(null)}
          actions={[
            { label: "Solo questa volta", onPick: saveThis, disabled: !onlyThisOk, hint: onlyThisOk ? undefined : "ripetizione, tipo e promemoria valgono per tutta la serie" },
            { label: "Questa e le successive", onPick: saveFollowing },
            { label: "Tutte", onPick: saveAll },
          ]}
        />
      )}
      {ask === "delete" && (
        <ActionSheet
          title="Si ripete: cosa elimino?"
          onClose={() => setAsk(null)}
          actions={[
            { label: "Solo questa volta", onPick: () => (agendaStore.put(skipOccurrence(item!, occ!.key)), done("Eliminata questa volta")) },
            {
              label: "Questa e le successive",
              onPick: () => {
                // dalla prima volta in poi = tutta la serie
                const [old, rest] = splitSeries(item!, occ!.key, {}, newId());
                agendaStore.put(rest ? clean(old) : removeItem(item!));
                done("Eliminate da qui in poi");
              },
            },
            { label: "Tutte", danger: true, onPick: () => (agendaStore.put(removeItem(item!)), done("Eliminata la serie")) },
          ]}
        />
      )}
    </>
  );
}
