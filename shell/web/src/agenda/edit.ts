// Spostare o allungare una volta di una voce (dal trascinamento nella griglia), con la scelta per le serie:
// solo questa volta, questa e le successive, tutte.
import { addDays, dayOf, isDate, newId, patchOccurrence, repeatOf, ruleFor, splitSeries, timeOf, untilOf, type Item, type Occurrence } from "./core";

export type Scope = "this" | "following" | "all";

/** Sposta l'inizio della serie dello stesso salto (giorni e ora) fatto sulla singola volta. */
export function shift(seriesStart: string, from: string, to: string): string {
  if (isDate(seriesStart) !== isDate(to)) return isDate(to) ? dayOf(seriesStart) : `${dayOf(seriesStart)}T${timeOf(to)}`;
  const days = Temporal.PlainDate.from(dayOf(from)).until(Temporal.PlainDate.from(dayOf(to))).days;
  return isDate(to) ? addDays(seriesStart, days) : `${addDays(seriesStart, days)}T${timeOf(to)}`;
}

/** Una regola dei preset segue il nuovo giorno (ogni lunedì → ogni martedì); una personalizzata resta com'è. */
function ruleAt(item: Item, start: string): string | undefined {
  const r = repeatOf(item.rrule, item.start ?? start);
  return r === "custom" || r === "none" ? item.rrule : ruleFor(r, start, untilOf(item.rrule, item.tz), item.tz);
}

/** Il giorno cambia e la regola è personalizzata: solo "questa volta" ha senso. */
export const onlyThisMakesSense = (o: Occurrence, start: string) => o.recurring && dayOf(start) !== dayOf(o.start) && repeatOf(o.item.rrule, o.item.start ?? start) === "custom";

/** Le voci da salvare dopo aver messo una volta a `start` (e, se c'è, con `duration` minuti). */
export function reschedule(o: Occurrence, change: { start: string; duration?: number }, scope: Scope, now = Date.now()): Item[] {
  const item = o.item;
  const dur = change.duration != null ? { duration: change.duration } : {};
  const touch = (it: Item): Item => ({ ...it, updated: Math.max(now, item.updated + 1) });
  if (!item.rrule || !o.key) return [touch({ ...item, start: change.start, ...dur })];
  if (scope === "this") return [patchOccurrence(item, o.key, { start: change.start === o.key ? undefined : change.start, ...dur }, now)].map((it) => clean(it, o.key));
  if (scope === "following") return splitSeries(item, o.key, { start: change.start, rrule: ruleAt(item, change.start), ...dur }, newId(), now);
  const start = shift(item.start!, o.start, change.start);
  return [touch({ ...item, start, rrule: ruleAt(item, start), ...dur })];
}

/** Toglie `start: undefined` lasciato nell'eccezione quando la volta torna al suo posto. */
function clean(it: Item, key: string): Item {
  const o = it.overrides?.[key];
  if (o && "start" in o && o.start === undefined) delete o.start;
  return it;
}
