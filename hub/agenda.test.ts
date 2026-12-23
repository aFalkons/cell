// Test dell'agenda: ripetizioni, ora legale, singole volte, serie spezzate, controlli e sincronizzazione.
// Il database è in memoria: la tua ~/Agenda non si tocca.
import { describe, expect, test } from "bun:test";
import { AgendaStore } from "./agenda.ts";
import { reschedule } from "../shell/web/src/agenda/edit.ts";
import { layoutDay } from "../shell/web/src/agenda/grid.ts";
import {
  overdue,
  occurrences,
  occurrencesOf,
  patchOccurrence,
  repeatOf,
  ruleFor,
  ruleLabel,
  sanitize,
  setDone,
  skipOccurrence,
  splitSeries,
  undated,
  untilOf,
  type Item,
} from "../shell/web/src/agenda/core.ts";

const TZ = "Europe/Rome";
const base = (o: Partial<Item>): Item => ({ id: "a", kind: "event", title: "Prova", tz: TZ, created: 1, updated: 1, ...o });
const starts = (items: Item[], from: string, to: string) => occurrences(items, from, to).map((o) => o.start);

describe("singole voci", () => {
  test("una voce con ora sta nel suo giorno, con la fine calcolata", () => {
    const [o] = occurrencesOf(base({ start: "2026-11-23T15:00", duration: 90 }), "2026-11-23", "2026-11-24");
    expect(o.end).toBe("2026-11-23T16:30");
    expect(occurrencesOf(base({ start: "2026-11-23T15:00" }), "2026-11-24", "2026-11-25")).toHaveLength(0);
  });
  test("tutto il giorno su più giorni tocca ogni giorno, fine esclusa", () => {
    const it = base({ start: "2026-11-23", days: 3 });
    expect(occurrencesOf(it, "2026-11-25", "2026-11-26")).toHaveLength(1);
    expect(occurrencesOf(it, "2026-11-26", "2026-11-27")).toHaveLength(0);
    expect(occurrencesOf(it, "2026-11-23", "2026-11-24")[0].end).toBe("2026-11-25");
  });
  test("una call che finisce a mezzanotte non compare il giorno dopo", () => {
    expect(occurrencesOf(base({ start: "2026-11-23T23:00", duration: 60 }), "2026-11-24", "2026-11-25")).toHaveLength(0);
    expect(occurrencesOf(base({ start: "2026-11-23T23:30", duration: 60 }), "2026-11-24", "2026-11-25")).toHaveLength(1);
  });
  test("le lapidi non si vedono", () => {
    expect(occurrencesOf(base({ start: "2026-11-23", deleted: 5 }), "2026-11-23", "2026-11-24")).toHaveLength(0);
  });
});

describe("ripetizioni", () => {
  test("ogni lunedì e mercoledì alle 9", () => {
    const it = base({ start: "2026-11-23T09:00", rrule: "FREQ=WEEKLY;BYDAY=MO,WE" });
    expect(starts([it], "2026-11-22", "2026-12-03")).toEqual(["2026-11-23T09:00", "2026-11-25T09:00", "2026-11-30T09:00", "2026-12-02T09:00"]);
  });
  test("l'ora resta quella anche dopo il cambio dell'ora legale", () => {
    const it = base({ start: "2026-10-23T09:00", rrule: "FREQ=WEEKLY" });
    expect(starts([it], "2026-10-23", "2026-11-07")).toEqual(["2026-10-23T09:00", "2026-10-30T09:00", "2026-11-06T09:00"]);
  });
  test("un'ora che non esiste (2:30 del 29 marzo) si salta, come dice RFC 5545", () => {
    const it = base({ start: "2026-03-27T02:30", rrule: "FREQ=DAILY;COUNT=4" });
    expect(starts([it], "2026-03-27", "2026-04-05")).toEqual(["2026-03-27T02:30", "2026-03-28T02:30", "2026-03-30T02:30", "2026-03-31T02:30"]);
  });
  test("compleanno del 29 febbraio: solo negli anni bisestili", () => {
    const it = base({ start: "2024-02-29", rrule: "FREQ=YEARLY" });
    expect(starts([it], "2025-01-01", "2029-01-01")).toEqual(["2028-02-29"]);
  });
  test("una volta saltata e una spostata in un altro giorno", () => {
    let it = base({ start: "2026-11-23T09:00", rrule: "FREQ=DAILY;COUNT=5" });
    it = skipOccurrence(it, "2026-11-24T09:00");
    it = patchOccurrence(it, "2026-11-25T09:00", { start: "2026-11-29T18:00" });
    expect(starts([it], "2026-11-23", "2026-11-30")).toEqual(["2026-11-23T09:00", "2026-11-26T09:00", "2026-11-27T09:00", "2026-11-29T18:00"]);
  });
  test("la volta spostata dentro l'intervallo si trova anche se l'originale è fuori", () => {
    const it = patchOccurrence(base({ start: "2026-11-23T09:00", rrule: "FREQ=WEEKLY" }), "2026-12-07T09:00", { start: "2026-11-24T10:00" });
    expect(starts([it], "2026-11-24", "2026-11-25")).toEqual(["2026-11-24T10:00"]);
  });
});

describe("questa e le successive", () => {
  test("la serie si spezza: la vecchia finisce prima, la nuova parte da lì con le modifiche", () => {
    const it = patchOccurrence(base({ start: "2026-11-02T09:00", rrule: "FREQ=WEEKLY;BYDAY=MO" }), "2026-11-30T09:00", { title: "spostata" });
    const [old, next] = splitSeries(it, "2026-11-23T09:00", { title: "Nuovo titolo", start: "2026-11-23T10:00" }, "b", 10);
    expect(starts([old], "2026-11-01", "2026-12-31")).toEqual(["2026-11-02T09:00", "2026-11-09T09:00", "2026-11-16T09:00"]);
    expect(starts([next], "2026-11-01", "2026-12-08")).toEqual(["2026-11-23T10:00", "2026-11-30T10:00", "2026-12-07T10:00"]);
    expect(next.title).toBe("Nuovo titolo");
    expect(Object.keys(next.overrides ?? {})).toEqual(["2026-11-30T09:00"]);
    expect(old.overrides).toEqual({});
  });
  test("con COUNT, la nuova serie si tiene le volte che mancano", () => {
    const it = base({ start: "2026-11-23", rrule: "FREQ=DAILY;COUNT=5" });
    const [old, next] = splitSeries(it, "2026-11-25", {}, "b", 10);
    expect(starts([old], "2026-11-01", "2026-12-31")).toEqual(["2026-11-23", "2026-11-24"]);
    expect(starts([next], "2026-11-01", "2026-12-31")).toEqual(["2026-11-25", "2026-11-26", "2026-11-27"]);
  });
  test("dalla prima volta cambia la serie intera", () => {
    const it = base({ start: "2026-11-23", rrule: "FREQ=DAILY" });
    const out = splitSeries(it, "2026-11-23", { title: "x" }, "b", 10);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("a");
  });
});

describe("task", () => {
  test("spuntare una volta di un task che si ripete non spunta le altre", () => {
    const it = setDone(base({ kind: "task", start: "2026-11-23", rrule: "FREQ=DAILY" }), "2026-11-24", true, 100);
    const done = occurrences([it], "2026-11-23", "2026-11-26").map((o) => !!o.done);
    expect(done).toEqual([false, true, false]);
    const undone = setDone(it, "2026-11-24", false, 200);
    expect(occurrences([undone], "2026-11-24", "2026-11-25")[0].done).toBeUndefined();
  });
  test("in ritardo: i task singoli aperti, e per quelli ripetuti solo l'ultima volta", () => {
    const items = [
      base({ id: "1", kind: "task", title: "vecchio", start: "2026-11-20" }),
      base({ id: "2", kind: "task", title: "fatto", start: "2026-11-20", done: 5 }),
      base({ id: "3", kind: "task", title: "ogni giorno", start: "2026-11-15", rrule: "FREQ=DAILY" }),
      base({ id: "4", kind: "task", title: "oggi", start: "2026-11-22" }),
    ];
    expect(overdue(items, "2026-11-22").map((o) => [o.title, o.start])).toEqual([
      ["vecchio", "2026-11-20"],
      ["ogni giorno", "2026-11-21"],
    ]);
  });
  test("senza data: aperti prima, i fatti da più di un giorno spariscono", () => {
    const now = 10 * 86_400_000;
    const items = [
      base({ id: "1", kind: "task", title: "fatto ora", done: now - 1000, created: 1 }),
      base({ id: "2", kind: "task", title: "aperto", created: 2 }),
      base({ id: "3", kind: "task", title: "fatto ieri l'altro", done: now - 3 * 86_400_000 }),
    ];
    expect(undated(items, now).map((i) => i.title)).toEqual(["aperto", "fatto ora"]);
  });
});

describe("regole del modulo", () => {
  test("i preset tornano indietro", () => {
    for (const r of ["daily", "weekdays", "weekly", "biweekly", "monthly", "yearly"] as const) {
      expect(repeatOf(ruleFor(r, "2026-11-23T09:00", "2026-12-31", TZ), "2026-11-23T09:00")).toBe(r);
    }
    expect(repeatOf("FREQ=DAILY;INTERVAL=3", "2026-11-23")).toBe("custom");
  });
  test("fino al: il giorno scelto è compreso", () => {
    const rule = ruleFor("daily", "2026-11-23T21:00", "2026-11-25", TZ)!;
    expect(untilOf(rule, TZ)).toBe("2026-11-25");
    expect(starts([base({ start: "2026-11-23T21:00", rrule: rule })], "2026-11-01", "2026-12-31")).toHaveLength(3);
    expect(untilOf(ruleFor("weekly", "2026-11-23", "2026-12-07", TZ), TZ)).toBe("2026-12-07");
  });
  test("le regole a parole", () => {
    expect(ruleLabel("FREQ=WEEKLY;BYDAY=MO", "2026-11-23", TZ)).toBe("Ogni settimana, il lunedì");
    expect(ruleLabel("FREQ=WEEKLY;BYDAY=MO,WE,FR", "2026-11-23", TZ)).toBe("Ogni settimana, lunedì, mercoledì e venerdì");
    expect(ruleLabel("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "2026-11-23", TZ)).toBe("Nei giorni feriali");
    expect(ruleLabel("FREQ=MONTHLY;BYMONTHDAY=23", "2026-11-23", TZ)).toBe("Ogni mese, il giorno 23");
    expect(ruleLabel("FREQ=YEARLY;UNTIL=20301123", "2026-11-23", TZ)).toBe("Ogni anno, il 23 novembre · fino al 23 nov 2030");
  });
});

describe("controlli su quello che arriva", () => {
  test("una voce buona passa, i campi vuoti spariscono", () => {
    const it = sanitize({ id: "x1", kind: "call", title: "Marco", start: "2026-11-23T15:00", link: "", created: 1, updated: 2 });
    expect(it).toEqual({ id: "x1", kind: "call", title: "Marco", start: "2026-11-23T15:00", created: 1, updated: 2 });
  });
  test("date impossibili, tipi strani e regole rotte si rifiutano", () => {
    expect(() => sanitize({ id: "x", kind: "event", start: "2026-02-30" })).toThrow("inizio");
    expect(() => sanitize({ id: "x", kind: "boh" })).toThrow("tipo");
    expect(() => sanitize({ id: "x", kind: "event", start: "2026-11-23", rrule: "FREQ=PRIMAVERA" })).toThrow("ripetizione");
    expect(() => sanitize({ id: "../x", kind: "event" })).toThrow("id");
    expect(() => sanitize({ id: "x", kind: "event", tz: "Marte/Olympus" })).toThrow("fuso");
  });
});

describe("sincronizzazione", () => {
  const item = (o: Partial<Item>) => base({ kind: "task", start: "2026-11-23", ...o });

  test("prima volta tutto, poi solo quello che è cambiato", () => {
    const s = new AgendaStore(":memory:");
    const a = s.sync(0, [item({ id: "1", updated: 10 }), item({ id: "2", updated: 10 })], 1000);
    expect(a.items).toHaveLength(2);
    const b = s.sync(a.rev, [item({ id: "2", title: "cambiato", updated: 20 })], 1000);
    expect(b.items.map((i) => i.title)).toEqual(["cambiato"]);
    expect(s.sync(b.rev, [], 1000).items).toHaveLength(0);
  });
  test("vince l'ultima modifica; una vecchia non sovrascrive", () => {
    const s = new AgendaStore(":memory:");
    s.sync(0, [item({ id: "1", title: "nuovo", updated: 20 })], 1000);
    const r = s.sync(1, [item({ id: "1", title: "vecchio", updated: 10 })], 1000);
    expect(r.items).toHaveLength(0);
    expect(s.get("1")?.title).toBe("nuovo");
  });
  test("le lapidi arrivano agli altri, ma non sono nell'elenco delle vive", () => {
    const s = new AgendaStore(":memory:");
    const a = s.sync(0, [item({ id: "1", updated: 10 })], 1000);
    const b = s.sync(a.rev, [item({ id: "1", updated: 20, deleted: 20 })], 1000);
    expect(b.items[0].deleted).toBe(20);
    expect(s.all()).toHaveLength(0);
  });
  test("le voci rotte si rifiutano una per una, le altre passano", () => {
    const s = new AgendaStore(":memory:");
    const r = s.sync(0, [item({ id: "1" }), { id: "2", kind: "event", start: "ieri" }], 1000);
    expect(r.items.map((i) => i.id)).toEqual(["1"]);
    expect(r.rejected).toEqual([{ id: "2", error: "inizio: data non valida" }]);
  });
  test("un orologio nel futuro non vince per sempre", () => {
    const s = new AgendaStore(":memory:");
    s.sync(0, [item({ id: "1", title: "dal futuro", updated: 10_000_000 })], 1000);
    expect(s.get("1")?.updated).toBe(1000);
    s.sync(0, [item({ id: "1", title: "dopo", updated: 2000 })], 2000);
    expect(s.get("1")?.title).toBe("dopo");
  });
  test("chi ascolta sa quando cambia qualcosa, e solo allora", () => {
    const s = new AgendaStore(":memory:");
    const revs: number[] = [];
    s.onChange((r) => revs.push(r));
    s.sync(0, [item({ id: "1", updated: 10 })], 1000);
    s.sync(0, [item({ id: "1", updated: 10 })], 1000);
    expect(revs).toEqual([1]);
  });
});

describe("griglia a ore", () => {
  const at = (id: string, start: string, duration: number) => occurrencesOf(base({ id, start, duration }), start.slice(0, 10), "2099-01-01")[0];
  test("le voci che si sovrappongono si dividono in colonne, le altre restano larghe", () => {
    const p = layoutDay([at("a", "2026-11-23T09:00", 60), at("b", "2026-11-23T09:30", 60), at("c", "2026-11-23T10:00", 30), at("d", "2026-11-23T12:00", 60)], "2026-11-23");
    const by = Object.fromEntries(p.map((x) => [x.o.id, [x.col, x.cols, x.top, x.height]]));
    expect(by).toEqual({ a: [0, 2, 540, 60], b: [1, 2, 570, 60], c: [0, 2, 600, 30], d: [0, 1, 720, 60] });
  });
  test("una voce a cavallo della mezzanotte si taglia nei due giorni; quelle corte restano toccabili", () => {
    const night = at("n", "2026-11-23T23:00", 120);
    expect(layoutDay([night], "2026-11-23")[0]).toMatchObject({ top: 1380, height: 60 });
    expect(layoutDay([night], "2026-11-24")[0]).toMatchObject({ top: 0, height: 60 });
    expect(layoutDay([at("z", "2026-11-23T10:00", 0)], "2026-11-23")[0].height).toBe(25);
  });
});

describe("trascinare nella griglia", () => {
  const weekly = base({ start: "2026-11-02T09:00", duration: 60, rrule: "FREQ=WEEKLY;BYDAY=MO" });
  const occ = (it: Item, day: string) => occurrencesOf(it, day, addDay(day))[0];
  const addDay = (d: string) => Temporal.PlainDate.from(d).add({ days: 1 }).toString();
  test("solo questa volta: un'eccezione, la serie resta", () => {
    const [it] = reschedule(occ(weekly, "2026-11-16"), { start: "2026-11-17T10:00" }, "this", 5);
    expect(starts([it], "2026-11-09", "2026-11-24")).toEqual(["2026-11-09T09:00", "2026-11-17T10:00", "2026-11-23T09:00"]);
  });
  test("tutte: la serie si sposta al martedì alle 10, compresa la regola", () => {
    const [it] = reschedule(occ(weekly, "2026-11-16"), { start: "2026-11-17T10:00", duration: 30 }, "all", 5);
    expect(it.rrule).toBe("FREQ=WEEKLY;BYDAY=TU");
    expect(starts([it], "2026-11-01", "2026-11-12")).toEqual(["2026-11-03T10:00", "2026-11-10T10:00"]);
    expect(it.duration).toBe(30);
  });
  test("questa e le successive: due serie", () => {
    const out = reschedule(occ(weekly, "2026-11-16"), { start: "2026-11-16T11:00" }, "following", 5);
    expect(out).toHaveLength(2);
    expect(starts(out, "2026-11-01", "2026-11-24")).toEqual(["2026-11-02T09:00", "2026-11-09T09:00", "2026-11-16T11:00", "2026-11-23T11:00"]);
  });
  test("allungare una voce singola cambia solo la durata", () => {
    const one = base({ start: "2026-11-23T09:00", duration: 60 });
    const [it] = reschedule(occ(one, "2026-11-23"), { start: "2026-11-23T09:00", duration: 90 }, "this", 5);
    expect([it.start, it.duration]).toEqual(["2026-11-23T09:00", 90]);
  });
});
