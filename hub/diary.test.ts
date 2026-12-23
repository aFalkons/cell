// Test del diario: formato delle pagine, sincronizzazione e conflitti (il diario non si perde mai).
// Le pagine vanno in una cartella temporanea e il database è in memoria: la tua ~/Agenda non si tocca.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiaryStore } from "./diary.ts";
import { excerpt, formatPage, mergePages, parsePage, workMarkdown, yearsBefore } from "../shell/web/src/agenda/diaryFormat.ts";

describe("formato delle pagine", () => {
  test("intestazione, umore, tag e righe scritte a mano", () => {
    const md = "---\ndata: 2026-11-22\numore: 4\ntag: [cell-agent, famiglia]\nluogo: Roma\n---\nOggi ho finito lo swipe.\n\nE poi basta.\n";
    const p = parsePage("2026-11-22", md);
    expect(p).toEqual({ date: "2026-11-22", mood: 4, tags: ["cell-agent", "famiglia"], text: "Oggi ho finito lo swipe.\n\nE poi basta.", extra: ["luogo: Roma"] });
    expect(formatPage(p)).toBe(md);
  });

  test("un file senza intestazione è tutto testo", () => {
    expect(parsePage("2026-11-22", "Solo due righe\nscritte a mano\n\n")).toMatchObject({ mood: null, tags: [], text: "Solo due righe\nscritte a mano" });
  });

  test("una pagina con solo l'umore", () => {
    expect(formatPage({ date: "2026-11-22", mood: 2, tags: [], text: "  \n", extra: [] })).toBe("---\ndata: 2026-11-22\numore: 2\n---\n");
  });

  test("tag puliti: niente virgole o parentesi", () => {
    const p = parsePage("2026-11-22", "---\ntag: lavoro,  casa ,lavoro\n---\nx");
    expect(p.tags).toEqual(["lavoro", "casa"]);
  });

  test("estratto: la prima riga che dice qualcosa, senza Markdown", () => {
    expect(excerpt("## Mattina\n\n**Bene**, ho fatto [la spesa](http://x)")).toBe("Mattina");
    expect(excerpt("---\n\n- [x] *corsa* al parco")).toBe("corsa al parco");
    expect(excerpt("a".repeat(100), 10)).toBe("aaaaaaaaa…");
  });

  test("un anno fa: il 29 febbraio diventa il 28", () => {
    expect(yearsBefore("2026-11-22", 1)).toBe("2025-11-22");
    expect(yearsBefore("2028-02-29", 1)).toBe("2027-02-28");
  });

  test("unire due versioni non perde niente", () => {
    const mac = parsePage("2026-11-22", "---\ntag: [a]\n---\nScritto sul Mac");
    expect(mergePages(mac, { text: "Scritto sul Mac e poi sul telefono", mood: 3, tags: ["b"] }, "nota")).toMatchObject({
      conflict: false,
      page: { text: "Scritto sul Mac e poi sul telefono", mood: 3, tags: ["a", "b"] },
    });
    // il telefono aveva una versione più vecchia: resta quella del Mac, ma l'umore nuovo vale
    expect(mergePages(mac, { text: "Scritto", mood: 5, tags: [] }, "nota")).toMatchObject({ conflict: false, page: { text: "Scritto sul Mac", mood: 5 } });
    const both = mergePages(mac, { text: "Tutt'altro", mood: null, tags: [] }, "nota");
    expect(both.conflict).toBe(true);
    expect(both.page.text).toBe("Scritto sul Mac\n\n---\n\n*nota*\n\nTutt'altro");
  });

  test("il lavoro degli agenti come pezzo di diario", () => {
    const md = workMarkdown({ date: "2026-11-22", projects: [{ name: "cell-agent", sessions: ["Agenda"], commits: [1, 2, 3].map((i) => ({ sha: `s${i}`, subject: `Commit ${i}` })) }] }, 2);
    expect(md).toBe("**Il lavoro degli agenti**\n- **cell-agent**: Agenda · 3 commit\n  - Commit 1\n  - Commit 2\n  - e altri 1");
  });
});

describe("sincronizzazione", () => {
  let dir: string;
  let store: DiaryStore;
  const page = (date: string, text: string, base: string | null = null, mood: number | null = null) => ({ date, text, mood, tags: [], base });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cell-diario-"));
    store = new DiaryStore(dir, new Database(":memory:"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("una pagina nuova diventa un file Markdown leggibile solo da te", () => {
    const r = store.sync("tel", [page("2026-11-22", "Ciao", null, 4)], []);
    const f = join(dir, "2026", "2026-11-22.md");
    expect(readFileSync(f, "utf8")).toBe("---\ndata: 2026-11-22\numore: 4\n---\nCiao\n");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(r.written).toEqual([{ date: "2026-11-22", hash: expect.any(String), mtime: expect.any(Number) }]);
    expect(Object.keys(r.index)).toEqual(["2026-11-22"]);
    expect(r.conflicts).toEqual([]);
  });

  test("dalla versione giusta si sovrascrive; le righe scritte a mano restano", () => {
    const f = join(dir, "2026", "2026-11-22.md");
    mkdirSync(join(dir, "2026"));
    writeFileSync(f, "---\ndata: 2026-11-22\nmeteo: sole\n---\nPrima\n");
    const base = store.read("2026-11-22")!.hash;
    const r = store.sync("tel", [page("2026-11-22", "Dopo", base)], []);
    expect(r.conflicts).toEqual([]);
    expect(readFileSync(f, "utf8")).toBe("---\ndata: 2026-11-22\nmeteo: sole\n---\nDopo\n");
  });

  test("cambiata anche sul Mac: si tengono tutte e due le versioni", () => {
    const first = store.sync("tel", [page("2026-11-22", "Dal telefono")], []).written[0].hash;
    // intanto la pagina si modifica sul Mac, a mano
    writeFileSync(join(dir, "2026", "2026-11-22.md"), "---\ndata: 2026-11-22\n---\nDal Mac\n");
    const r = store.sync("tel", [page("2026-11-22", "Dal telefono, e altro", first)], [], new Date("2026-11-22T14:33:00"));
    expect(r.conflicts).toEqual(["2026-11-22"]);
    expect(r.written).toEqual([]);
    expect(r.pages[0].text).toMatch(/^Dal Mac\n\n---\n\n\*Scritto in Cell alle 14:33.*\*\n\nDal telefono, e altro$/);
    expect(readFileSync(join(dir, "2026", "2026-11-22.md"), "utf8")).toContain("Dal telefono, e altro");
  });

  test("risposta persa: lo stesso telefono non litiga con se stesso", () => {
    store.sync("tel", [page("2026-11-22", "Uno")], []);
    // la risposta non è arrivata: il telefono manda di nuovo, sempre dalla versione di prima (nessuna)
    const r = store.sync("tel", [page("2026-11-22", "Uno e due")], []);
    expect(r.conflicts).toEqual([]);
    expect(store.read("2026-11-22")!.text).toBe("Uno e due");
    // un altro telefono dalla stessa versione vecchia invece unisce
    const other = store.sync("altro", [page("2026-11-22", "Diverso")], []);
    expect(other.conflicts).toEqual(["2026-11-22"]);
  });

  test("una pagina svuotata si cancella", () => {
    const h = store.sync("tel", [page("2026-11-22", "Ciao")], []).written[0].hash;
    const r = store.sync("tel", [page("2026-11-22", "", h)], []);
    expect(r.written).toEqual([{ date: "2026-11-22", hash: null, mtime: null }]);
    expect(existsSync(join(dir, "2026", "2026-11-22.md"))).toBe(false);
    expect(r.index).toEqual({});
  });

  test("svuotata sul telefono ma cambiata sul Mac: resta quella del Mac", () => {
    const h = store.sync("tel", [page("2026-11-22", "Ciao")], []).written[0].hash;
    writeFileSync(join(dir, "2026", "2026-11-22.md"), "Ciao, riscritta sul Mac\n");
    const r = store.sync("tel", [page("2026-11-22", "", h)], []);
    expect(r.pages[0].text).toBe("Ciao, riscritta sul Mac");
    expect(r.conflicts).toEqual([]);
  });

  test("indice e pagine richieste; i file estranei si ignorano", () => {
    store.sync("tel", [page("2026-11-21", "Ieri"), page("2025-11-22", "Un anno fa")], []);
    writeFileSync(join(dir, "2026", "appunti.md"), "x");
    writeFileSync(join(dir, "2026", "2026-02-30.md"), "x");
    utimesSync(join(dir, "2025", "2025-11-22.md"), new Date(1_000_000), new Date(1_000_000));
    const r = store.sync("tel", [], ["2025-11-22", "2026-01-01", "../../etc/passwd"]);
    expect(Object.keys(r.index).sort()).toEqual(["2025-11-22", "2026-11-21"]);
    expect(r.index["2025-11-22"]).toBe(1_000_000);
    expect(r.pages.map((p) => p.date)).toEqual(["2025-11-22"]);
  });

  test("controlli: date, umore, lunghezza", () => {
    const r = store.sync("tel", [page("2026-02-30", "x"), page("../x", "x"), { ...page("2026-11-22", "x"), mood: 9 }, { date: "2026-11-22" }], []);
    expect(r.rejected.map((x) => x.error)).toEqual(["data non valida", "data non valida", "umore non valido (da 1 a 5)", "testo mancante"]);
    expect(() => store.sync("", [], [])).toThrow("client non valido");
  });
});
