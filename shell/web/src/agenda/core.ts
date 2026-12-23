/// <reference types="temporal-spec/global" />
// Il cuore dell'agenda: tipi, ripetizioni, singole volte e modifiche. TypeScript puro, senza React né rete:
// è lo stesso sul telefono (Temporal della WebView) e sul Mac (l'hub lo importa da qui, con il polyfill).
// Le scelte (ora locale + fuso, RRULE, eccezioni per singola volta) stanno tutte qui.
import { RRuleTemporal } from "rrule-temporal";

export type Kind = "event" | "call" | "task" | "prompt" | "note";
export const KINDS: Kind[] = ["event", "call", "task", "note"];
export const KIND_LABEL: Record<Kind, string> = { event: "Evento", call: "Call", task: "Da fare", prompt: "Prompt", note: "Nota" };

/** Un prompt da mandare a un agente (tappa 4). */
export type PromptSpec = { projectId: string; target: "new" | string; agentId?: string; model?: string; effort?: string; after?: "idle"; draftOnly?: boolean; text: string };

/** Cosa si può cambiare di una singola volta di una voce che si ripete. */
export type Override = { title?: string; notes?: string; start?: string; duration?: number; done?: number; link?: string; place?: string };

export type Item = {
  id: string;
  kind: Kind;
  title: string;
  notes?: string;
  /** "2026-11-23" (tutto il giorno, o un task per quel giorno) oppure "2026-11-23T15:00", in ora locale */
  start?: string;
  /** fuso in cui leggere l'ora (IANA) */
  tz?: string;
  /** minuti, per le voci con ora */
  duration?: number;
  /** giorni, per quelle di tutto il giorno (1 se manca) */
  days?: number;
  /** regola RRULE senza DTSTART (l'inizio è `start`): "FREQ=WEEKLY;BYDAY=MO" */
  rrule?: string;
  /** chiave = inizio originale della singola volta; null = saltata */
  overrides?: Record<string, Override | null>;
  /** minuti prima dell'inizio (per le voci senza ora: prima delle 9 di quel giorno) */
  reminders?: number[];
  /** scadenza di un task: "entro quando", diversa da `start` che è "quando lo faccio" */
  due?: string;
  /** task fatto (ms); per quelli che si ripetono sta nell'override della singola volta */
  done?: number;
  link?: string;
  place?: string;
  people?: string[];
  prompt?: PromptSpec;
  tags?: string[];
  created: number;
  updated: number;
  /** cancellata (ms): resta come lapide, così la copia sul telefono lo sa */
  deleted?: number;
};

/** Una volta di una voce, pronta da mostrare. */
export type Occurrence = {
  id: string;
  /** inizio originale della singola volta: "" se la voce non si ripete */
  key: string;
  kind: Kind;
  title: string;
  notes?: string;
  link?: string;
  place?: string;
  /** dopo l'eventuale spostamento */
  start: string;
  /** voci con ora: inizio + durata; tutto il giorno: l'ultimo giorno, incluso */
  end: string;
  allDay: boolean;
  done?: number;
  recurring: boolean;
  item: Item;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
export const isDate = (s: string | undefined): s is string => !!s && DATE.test(s);
export const isDateTime = (s: string | undefined): s is string => !!s && DATETIME.test(s);
export const dayOf = (s: string) => s.slice(0, 10);
export const timeOf = (s: string) => (isDateTime(s) ? s.slice(11, 16) : "");

export function localTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Rome";
  } catch {
    return "Europe/Rome";
  }
}
export const today = (tz = localTz()) => Temporal.Now.plainDateISO(tz).toString();
export const nowLocal = (tz = localTz()) => Temporal.Now.plainDateTimeISO(tz).toString({ smallestUnit: "minute" });
export const addDays = (date: string, n: number) => Temporal.PlainDate.from(dayOf(date)).add({ days: n }).toString();
export const weekday = (date: string) => Temporal.PlainDate.from(dayOf(date)).dayOfWeek; // 1 = lunedì
export const mondayOf = (date: string) => addDays(date, 1 - weekday(date));

export const addMonths = (date: string, n: number) => Temporal.PlainDate.from(dayOf(date)).add({ months: n }).toString();
export const firstOfMonth = (date: string) => `${date.slice(0, 7)}-01`;
/** Minuti fra due ore locali (orologio da muro: è quello che si vede nella griglia). */
export const minutesBetween = (a: string, b: string) =>
  Temporal.PlainDateTime.from(isDate(a) ? `${a}T00:00` : a).until(Temporal.PlainDateTime.from(isDate(b) ? `${b}T00:00` : b), { largestUnit: "minutes" }).minutes;
/** Minuti dall'inizio del giorno: "2026-11-23T15:30" → 930. */
export const minuteOfDay = (dt: string) => (isDateTime(dt) ? Number(dt.slice(11, 13)) * 60 + Number(dt.slice(14, 16)) : 0);
export const atMinute = (date: string, min: number) => `${dayOf(date)}T${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** Somma minuti a un'ora locale passando per il fuso (così l'ora legale conta giusta). */
export function addMinutes(dt: string, minutes: number, tz = localTz()): string {
  return Temporal.PlainDateTime.from(dt).toZonedDateTime(tz).add({ minutes }).toPlainDateTime().toString({ smallestUnit: "minute" });
}

/** Istante (ms) di un'ora locale; per una data sola, le 9 di quel giorno (l'ora dei promemoria "del giorno"). */
export function instantOf(start: string, tz = localTz()): number {
  const dt = isDate(start) ? `${start}T09:00` : start;
  return Temporal.PlainDateTime.from(dt).toZonedDateTime(tz).epochMilliseconds;
}

// ------------------------------------------------------------------ ripetizioni

const WD = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

function rule(item: Item): RRuleTemporal | null {
  if (!item.rrule || !item.start) return null;
  const tz = item.tz || localTz();
  const allDay = isDate(item.start);
  const dtstart = Temporal.PlainDateTime.from(allDay ? `${item.start}T00:00` : item.start).toZonedDateTime(tz);
  return new RRuleTemporal({ rruleString: item.rrule, dtstart, allDay });
}

/** La regola è leggibile? (Per controllare quello che arriva dal telefono o dagli agenti.) */
export function validRule(rrule: string, start: string): boolean {
  try {
    const r = rule({ id: "", kind: "event", title: "", created: 0, updated: 0, rrule, start });
    r?.all((_, i) => i < 2);
    return !!r;
  } catch {
    return false;
  }
}

function endOf(start: string, item: Item, tz: string): string {
  if (isDate(start)) return addDays(start, Math.max(1, item.days ?? 1) - 1);
  return addMinutes(start, item.duration ?? (item.kind === "task" || item.kind === "prompt" ? 0 : 60), tz);
}

function occ(item: Item, key: string, o: Override | undefined, tz: string): Occurrence {
  const start = o?.start ?? (key || item.start!);
  return {
    id: item.id,
    key,
    kind: item.kind,
    title: o?.title ?? item.title,
    notes: o?.notes ?? item.notes,
    link: o?.link ?? item.link,
    place: o?.place ?? item.place,
    start,
    end: endOf(start, o?.duration != null ? { ...item, duration: o.duration } : item, tz),
    allDay: isDate(start),
    done: item.rrule ? o?.done || undefined : item.done,
    recurring: !!item.rrule,
    item,
  };
}

/** La singola volta tocca i giorni [from, to)? */
function touches(o: Occurrence, from: string, to: string): boolean {
  if (o.allDay) return o.start < to && o.end >= from;
  const s = dayOf(o.start);
  const e = o.end > o.start && timeOf(o.end) === "00:00" ? addDays(o.end, -1) : dayOf(o.end); // finisce a mezzanotte: non tocca il giorno dopo
  return s < to && e >= from;
}

const MAX_PER_ITEM = 1000;

/** Tutte le volte di una voce nei giorni [from, to). */
export function occurrencesOf(item: Item, from: string, to: string): Occurrence[] {
  if (item.deleted || !item.start) return [];
  const tz = item.tz || localTz();
  if (!item.rrule) {
    const o = occ(item, "", undefined, tz);
    return touches(o, from, to) ? [o] : [];
  }
  const r = rule(item);
  if (!r) return [];
  const allDay = isDate(item.start);
  // si parte un po' prima: una volta lunga iniziata prima di `from` può arrivarci dentro
  const span = allDay ? Math.max(1, item.days ?? 1) : Math.ceil((item.duration ?? 60) / 1440) + 1;
  const a = Temporal.PlainDateTime.from(`${addDays(from, -span)}T00:00`).toZonedDateTime(tz);
  const b = Temporal.PlainDateTime.from(`${to}T00:00`).toZonedDateTime(tz);
  const seen = new Set<string>();
  const out: Occurrence[] = [];
  for (const z of r.between(a, b, true).slice(0, MAX_PER_ITEM)) {
    const pdt = z.toPlainDateTime();
    const key = allDay ? pdt.toPlainDate().toString() : pdt.toString({ smallestUnit: "minute" });
    seen.add(key);
    const o = item.overrides?.[key];
    if (o === null) continue;
    const x = occ(item, key, o, tz);
    if (touches(x, from, to)) out.push(x);
  }
  // volte spostate dentro l'intervallo da fuori
  for (const [key, o] of Object.entries(item.overrides ?? {})) {
    if (!o?.start || seen.has(key)) continue;
    const x = occ(item, key, o, tz);
    if (touches(x, from, to)) out.push(x);
  }
  return out;
}

/** Ordine nella giornata: tutto il giorno prima, poi per ora; a parità i task dopo. */
export function byTime(a: Occurrence, b: Occurrence): number {
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  if (a.start !== b.start) return a.start < b.start ? -1 : 1;
  return (a.kind === "task" ? 1 : 0) - (b.kind === "task" ? 1 : 0) || a.title.localeCompare(b.title);
}

export function occurrences(items: Iterable<Item>, from: string, to: string): Occurrence[] {
  const out: Occurrence[] = [];
  for (const it of items) out.push(...occurrencesOf(it, from, to));
  return out.sort(byTime);
}

/**
 * Task rimasti indietro prima di `day`. Per quelli che si ripetono conta solo l'ultima volta passata:
 * un task di ogni giorno saltato per una settimana è un ritardo solo, non sette.
 */
export function overdue(items: Iterable<Item>, day: string): Occurrence[] {
  const out: Occurrence[] = [];
  for (const it of items) {
    if (it.kind !== "task" || it.deleted || !it.start || dayOf(it.start) >= day) continue;
    if (!it.rrule) {
      if (!it.done) out.push(occ(it, "", undefined, it.tz || localTz()));
      continue;
    }
    const past = occurrencesOf(it, addDays(day, -60), day).filter((o) => dayOf(o.start) < day);
    const last = past[past.length - 1];
    if (last && !last.done) out.push(last);
  }
  return out.sort(byTime);
}

/** Task senza giorno ("Da fare"): quelli aperti, e quelli fatti nelle ultime 24 ore. */
export function undated(items: Iterable<Item>, now = Date.now()): Item[] {
  return [...items]
    .filter((it) => it.kind === "task" && !it.deleted && !it.start && (!it.done || now - it.done < 86_400_000))
    .sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || a.created - b.created);
}

// ------------------------------------------------------------------ modifiche (restituiscono voci nuove)

const touch = (it: Item, now: number): Item => ({ ...it, updated: Math.max(now, it.updated + 1) });

/** Cambia una sola volta (o la voce intera, se non si ripete). */
export function patchOccurrence(item: Item, key: string, patch: Override, now = Date.now()): Item {
  if (!item.rrule || !key) return touch({ ...item, ...patch }, now);
  const prev = item.overrides?.[key] ?? {};
  return touch({ ...item, overrides: { ...item.overrides, [key]: { ...prev, ...patch } } }, now);
}

export function skipOccurrence(item: Item, key: string, now = Date.now()): Item {
  return touch({ ...item, overrides: { ...item.overrides, [key]: null } }, now);
}

export function setDone(item: Item, key: string, done: boolean, now = Date.now()): Item {
  if (!item.rrule || !key) {
    const { done: _, ...rest } = item;
    return touch(done ? { ...rest, done: now } : rest, now);
  }
  const { done: _, ...prev } = item.overrides?.[key] ?? {};
  return touch({ ...item, overrides: { ...item.overrides, [key]: done ? { ...prev, done: now } : prev } }, now);
}

export const removeItem = (item: Item, now = Date.now()): Item => touch({ ...item, deleted: now }, now);

const parts = (rrule: string) => Object.fromEntries(rrule.split(";").filter(Boolean).map((p) => p.split("=") as [string, string]));
const joinParts = (p: Record<string, string>) =>
  Object.entries(p)
    .map(([k, v]) => `${k}=${v}`)
    .join(";");

/** UNTIL per "fino al giorno X compreso" (per le voci con ora va in UTC, come vuole RFC 5545). */
function untilValue(lastDay: string, allDay: boolean, tz: string): string {
  if (allDay) return lastDay.replaceAll("-", "");
  const end = Temporal.PlainDateTime.from(`${lastDay}T23:59:59`).toZonedDateTime(tz).toInstant().toString();
  return end.replace(/[-:]/g, "").replace(/\.\d+/, "");
}

/** La regola che finisce l'ultima volta prima di `key`. */
function untilBefore(item: Item, key: string, tz: string): string {
  if (isDate(key)) return addDays(key, -1).replaceAll("-", "");
  return Temporal.PlainDateTime.from(key).toZonedDateTime(tz).subtract({ seconds: 1 }).toInstant().toString().replace(/[-:]/g, "").replace(/\.\d+/, "");
}

/**
 * "Questa e le successive": la serie si spezza in due. La vecchia finisce prima di `key`, la nuova parte da `key`
 * con le modifiche e si porta via le eccezioni da lì in poi. Se `key` è la prima volta, cambia la serie intera.
 */
export function splitSeries(item: Item, key: string, patch: Partial<Item>, newId: string, now = Date.now()): Item[] {
  if (!item.rrule || !item.start || key <= item.start) return [touch({ ...item, ...patch }, now)];
  const tz = item.tz || localTz();
  const p = parts(item.rrule);
  let count: string | undefined;
  if (p.COUNT) {
    const before = (rule(item)?.all() ?? []).filter((z) => (isDate(key) ? z.toPlainDate().toString() : z.toPlainDateTime().toString({ smallestUnit: "minute" })) < key).length;
    count = String(Math.max(1, Number(p.COUNT) - before));
    delete p.COUNT;
  }
  const oldRule = joinParts({ ...p, UNTIL: untilBefore(item, key, tz) });
  const keep: Record<string, Override | null> = {};
  const moved: Record<string, Override | null> = {};
  for (const [k, v] of Object.entries(item.overrides ?? {})) (k < key ? keep : moved)[k] = v;
  const newRule = patch.rrule ?? joinParts(count ? { ...p, COUNT: count } : p);
  const old = touch({ ...item, rrule: oldRule, overrides: keep }, now);
  const next: Item = { ...item, ...patch, id: newId, start: patch.start ?? key, rrule: newRule || undefined, overrides: moved, created: now, updated: now };
  if (!next.rrule) delete next.rrule;
  return [old, next];
}

// ------------------------------------------------------------------ regole per il modulo

export type Repeat = "none" | "daily" | "weekdays" | "weekly" | "biweekly" | "monthly" | "yearly" | "custom";
export const REPEAT_LABEL: Record<Repeat, string> = {
  none: "Mai",
  daily: "Ogni giorno",
  weekdays: "Giorni feriali",
  weekly: "Ogni settimana",
  biweekly: "Ogni 2 settimane",
  monthly: "Ogni mese",
  yearly: "Ogni anno",
  custom: "Personalizzata",
};

export function ruleFor(r: Repeat, start: string, until?: string, tz = localTz()): string | undefined {
  const d = Temporal.PlainDate.from(dayOf(start));
  const base: Record<Exclude<Repeat, "none" | "custom">, string> = {
    daily: "FREQ=DAILY",
    weekdays: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
    weekly: `FREQ=WEEKLY;BYDAY=${WD[d.dayOfWeek - 1]}`,
    biweekly: `FREQ=WEEKLY;INTERVAL=2;BYDAY=${WD[d.dayOfWeek - 1]}`,
    monthly: `FREQ=MONTHLY;BYMONTHDAY=${d.day}`,
    yearly: "FREQ=YEARLY",
  };
  if (r === "none" || r === "custom") return undefined;
  return until ? `${base[r]};UNTIL=${untilValue(until, isDate(start), tz)}` : base[r];
}

/** Il preset di una regola (UNTIL a parte), per rimettere il modulo com'era. */
export function repeatOf(rrule: string | undefined, start: string): Repeat {
  if (!rrule) return "none";
  const { UNTIL: _, ...p } = parts(rrule);
  const bare = joinParts(p);
  for (const r of ["daily", "weekdays", "weekly", "biweekly", "monthly", "yearly"] as const) if (ruleFor(r, start) === bare) return r;
  return "custom";
}

/** "fino al" (data, compresa) di una regola, se c'è. */
export function untilOf(rrule: string | undefined, tz = localTz()): string | undefined {
  const u = rrule && parts(rrule).UNTIL;
  if (!u) return undefined;
  const date = `${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}`;
  if (u.length === 8) return date;
  const iso = `${date}T${u.slice(9, 11)}:${u.slice(11, 13)}:${u.slice(13, 15)}Z`;
  return Temporal.Instant.from(iso).toZonedDateTimeISO(tz).toPlainDate().toString();
}

const DAY_NAME = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
const MONTH_NAME = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];

/** La regola a parole: "Ogni settimana, il lunedì · fino al 3 dicembre". */
export function ruleLabel(rrule: string | undefined, start: string, tz = localTz()): string {
  if (!rrule) return "Non si ripete";
  const p = parts(rrule);
  const d = Temporal.PlainDate.from(dayOf(start));
  const n = Number(p.INTERVAL ?? 1);
  const days = (p.BYDAY ?? "").split(",").filter(Boolean);
  let s: string;
  if (p.FREQ === "WEEKLY" && days.join(",") === "MO,TU,WE,TH,FR" && n === 1) s = "Nei giorni feriali";
  else if (p.FREQ === "DAILY") s = n === 1 ? "Ogni giorno" : `Ogni ${n} giorni`;
  else if (p.FREQ === "WEEKLY") {
    const names = (days.length ? days : [WD[d.dayOfWeek - 1]]).map((x) => DAY_NAME[WD.indexOf(x.slice(-2))] ?? x);
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}` : names[0];
    const art = names.length > 1 ? "" : names[0] === "domenica" ? "la " : "il ";
    s = n === 1 ? `Ogni settimana, ${art}${list}` : `Ogni ${n} settimane, ${art}${list}`;
  } else if (p.FREQ === "MONTHLY") s = `${n === 1 ? "Ogni mese" : `Ogni ${n} mesi`}, il giorno ${p.BYMONTHDAY ?? d.day}`;
  else if (p.FREQ === "YEARLY") s = `${n === 1 ? "Ogni anno" : `Ogni ${n} anni`}, il ${d.day} ${MONTH_NAME[d.month - 1]}`;
  else s = "Si ripete";
  const until = untilOf(rrule, tz);
  if (until) s += ` · fino al ${fmtShort(until)}${until.slice(0, 4) !== today(tz).slice(0, 4) ? ` ${until.slice(0, 4)}` : ""}`;
  else if (p.COUNT) s += ` · ${p.COUNT} volte`;
  return s;
}

// ------------------------------------------------------------------ parole e numeri

const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("it-IT", { ...o, timeZone: "UTC" });
const asUtc = (date: string) => new Date(`${dayOf(date)}T12:00:00Z`);
/** "domenica 22 novembre" */
export const fmtDay = (date: string) => fmt({ weekday: "long", day: "numeric", month: "long" }).format(asUtc(date));
/** "22 nov" */
export const fmtShort = (date: string) => fmt({ day: "numeric", month: "short" }).format(asUtc(date));
/** "novembre 2026" */
export const fmtMonth = (date: string) => fmt({ month: "long", year: "numeric" }).format(asUtc(date));
/** "lu" … "do" */
export const fmtWeekdayShort = (date: string) => DAY_NAME[weekday(date) - 1].slice(0, 2);
export const fmtDuration = (min: number) => (min < 60 ? `${min} min` : min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`);

/** "16–22 nov", "30 nov – 6 dic" */
export function fmtRange(from: string, lastDay: string): string {
  if (from === lastDay) return fmtDay(from);
  if (from.slice(0, 7) === lastDay.slice(0, 7)) return `${Number(from.slice(8))}–${fmtShort(lastDay)}`;
  return `${fmtShort(from)} – ${fmtShort(lastDay)}`;
}
export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "oggi", "domani", "ieri", altrimenti "mar 24 nov". */
export function relDay(date: string, ref = today()): string {
  const diff = Temporal.PlainDate.from(ref).until(Temporal.PlainDate.from(dayOf(date)), { largestUnit: "days" }).days;
  if (diff === 0) return "oggi";
  if (diff === 1) return "domani";
  if (diff === -1) return "ieri";
  return `${fmtWeekdayShort(date)} ${fmtShort(date)}`;
}

export function reminderLabel(min: number): string {
  if (min === 0) return "All'ora";
  if (min < 60) return `${min} min prima`;
  if (min < 1440) return `${min / 60} ${min === 60 ? "ora" : "ore"} prima`;
  return min === 1440 ? "Il giorno prima" : `${min / 1440} giorni prima`;
}

// ------------------------------------------------------------------ controllo e sincronizzazione

const str = (v: unknown, max: number, name: string): string | undefined => {
  if (v == null || v === "") return undefined;
  if (typeof v !== "string") throw new Error(`${name}: deve essere un testo`);
  if (v.length > max) throw new Error(`${name}: troppo lungo`);
  return v;
};
const num = (v: unknown, name: string, min = 0, max = Number.MAX_SAFE_INTEGER): number | undefined => {
  if (v == null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new Error(`${name}: numero non valido`);
  return Math.round(v);
};
const when = (v: unknown, name: string): string | undefined => {
  const s = str(v, 16, name);
  if (s && !isDate(s) && !isDateTime(s)) throw new Error(`${name}: data non valida`);
  if (s) {
    try {
      Temporal.PlainDateTime.from(isDate(s) ? `${s}T00:00` : s, { overflow: "reject" }); // 2026-02-30 → errore
    } catch {
      throw new Error(`${name}: data non valida`);
    }
  }
  return s;
};

function override(v: unknown, k: string): Override | null {
  if (v === null) return null;
  if (typeof v !== "object") throw new Error("eccezione non valida");
  const o = v as Record<string, unknown>;
  const out: Override = {
    title: str(o.title, 500, "titolo"),
    notes: str(o.notes, 50_000, "note"),
    start: when(o.start, `inizio di ${k}`),
    duration: num(o.duration, "durata", 0, 60 * 24 * 31),
    done: num(o.done, "fatto"),
    link: str(o.link, 2000, "link"),
    place: str(o.place, 500, "luogo"),
  };
  return Object.fromEntries(Object.entries(out).filter(([, x]) => x !== undefined)) as Override;
}

/** Una voce arrivata da fuori (telefono, agenti), controllata campo per campo. Lancia un Error in italiano. */
export function sanitize(raw: unknown): Item {
  if (!raw || typeof raw !== "object") throw new Error("voce non valida");
  const r = raw as Record<string, unknown>;
  const id = str(r.id, 64, "id");
  if (!id || !/^[\w-]+$/.test(id)) throw new Error("id non valido");
  const kind = r.kind as Kind;
  if (!["event", "call", "task", "prompt", "note"].includes(kind)) throw new Error("tipo non valido");
  const item: Item = {
    id,
    kind,
    title: str(r.title, 500, "titolo") ?? "",
    notes: str(r.notes, 50_000, "note"),
    start: when(r.start, "inizio"),
    tz: str(r.tz, 64, "fuso"),
    duration: num(r.duration, "durata", 0, 60 * 24 * 31),
    days: num(r.days, "giorni", 1, 366),
    rrule: str(r.rrule, 300, "ripetizione"),
    reminders: Array.isArray(r.reminders) ? r.reminders.slice(0, 10).map((m) => num(m, "promemoria", 0, 60 * 24 * 60)!) : undefined,
    due: when(r.due, "scadenza"),
    done: num(r.done, "fatto"),
    link: str(r.link, 2000, "link"),
    place: str(r.place, 500, "luogo"),
    people: Array.isArray(r.people) ? r.people.slice(0, 50).map((p) => str(p, 200, "persona")!).filter(Boolean) : undefined,
    tags: Array.isArray(r.tags) ? r.tags.slice(0, 30).map((p) => str(p, 60, "tag")!).filter(Boolean) : undefined,
    created: num(r.created, "creata") ?? Date.now(),
    updated: num(r.updated, "modificata") ?? Date.now(),
    deleted: num(r.deleted, "cancellata"),
  };
  if (item.tz) {
    try {
      Temporal.Now.plainDateTimeISO(item.tz);
    } catch {
      throw new Error("fuso non valido");
    }
  }
  if (item.rrule && (!item.start || !validRule(item.rrule, item.start))) throw new Error("ripetizione non valida");
  if (r.overrides && typeof r.overrides === "object") {
    const entries = Object.entries(r.overrides as Record<string, unknown>);
    if (entries.length > 2000) throw new Error("troppe eccezioni");
    item.overrides = Object.fromEntries(entries.map(([k, v]) => [when(k, "eccezione")!, override(v, k)]));
  }
  if (r.prompt && typeof r.prompt === "object") {
    const p = r.prompt as Record<string, unknown>;
    item.prompt = {
      projectId: str(p.projectId, 100, "progetto") ?? "",
      target: str(p.target, 100, "sessione") ?? "new",
      agentId: str(p.agentId, 60, "agente"),
      model: str(p.model, 100, "modello"),
      effort: str(p.effort, 30, "effort"),
      after: p.after === "idle" ? "idle" : undefined,
      draftOnly: p.draftOnly === true || undefined,
      text: str(p.text, 20_000, "prompt") ?? "",
    };
  }
  return Object.fromEntries(Object.entries(item).filter(([, x]) => x !== undefined)) as Item;
}

/** Fra due versioni della stessa voce vince l'ultima modifica; a parità decide il contenuto (uguale ovunque). */
export function newer(a: Item, b: Item | undefined): boolean {
  if (!b) return true;
  if (a.updated !== b.updated) return a.updated > b.updated;
  return JSON.stringify(a) > JSON.stringify(b);
}

export const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
