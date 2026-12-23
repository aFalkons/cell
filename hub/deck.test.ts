import { describe, expect, test } from "bun:test";
import { action, defaultDeck, validDeck } from "./deck.ts";

const key = (id: string, a: unknown = { type: "mic" }) => ({ id, label: "Tasto", icon: { kind: "symbol", name: "mic" }, action: a });

const at = (x: number, y: number, extra: Record<string, unknown> = {}) => ({ x, y, w: 1, h: 1, ...extra });

describe("validDeck", () => {
  test("le pagine di prima (18 posti in fila) diventano elementi con la loro cella", () => {
    const d = validDeck({ version: 1, pages: [{ id: "p1", name: "Mac", keys: [key("a"), null, key("b"), ...Array(4).fill(null), key("c")] }] });
    expect(d.version).toBe(2);
    expect(d.pages[0].items.map((i) => [i.id, i.x, i.y, i.w, i.h])).toEqual([
      ["a", 0, 0, 1, 1],
      ["b", 2, 0, 1, 1],
      ["c", 1, 1, 1, 1],
    ]);
  });
  test("tasti e widget insieme; un tasto grande resta dentro la pagina", () => {
    expect(() => validDeck({ pages: [{ id: "p", name: "A", items: [{ ...key("k"), ...at(5, 2), w: 3, h: 2 }] }] })).toThrow();
    const big = validDeck({ pages: [{ id: "p", name: "A", items: [{ ...key("k"), ...at(3, 1), w: 3, h: 2 }] }] });
    expect(big.pages[0].items[0]).toMatchObject({ w: 3, h: 2 });
    const d = validDeck({
      pages: [{ id: "p", name: "A", items: [{ ...key("k"), ...at(5, 2) }, { id: "w", kind: "widget", widget: "music", x: 0, y: 0, w: 3, h: 2, options: { big: true, n: 3, s: "x", bad: { a: 1 } } }] }],
    });
    const [w, k] = d.pages[0].items;
    expect(w).toMatchObject({ kind: "widget", widget: "music", w: 3, h: 2, options: { big: true, n: 3, s: "x" } });
    expect((w as { options: object }).options).not.toHaveProperty("bad");
    expect(k).toMatchObject({ id: "k", x: 5, y: 2, w: 1, h: 1 });
  });
  test("niente fuori dalla griglia né sovrapposto", () => {
    const wid = (x: number, y: number, w: number, h: number) => ({ id: `w${x}${y}`, kind: "widget", widget: "clock", x, y, w, h });
    expect(() => validDeck({ pages: [{ id: "p", name: "A", items: [wid(4, 0, 3, 1)] }] })).toThrow();
    expect(() => validDeck({ pages: [{ id: "p", name: "A", items: [wid(0, 2, 1, 2)] }] })).toThrow();
    expect(() => validDeck({ pages: [{ id: "p", name: "A", items: [wid(0, 0, 2, 2), { ...key("k"), ...at(1, 1) }] }] })).toThrow();
    expect(() => validDeck({ pages: [{ id: "p", name: "A", items: [{ ...key("k"), x: 0.5, y: 0 }] }] })).toThrow();
    expect(() => validDeck({ pages: [{ id: "p", name: "A", items: [{ id: "w", kind: "widget", widget: "<b>", x: 0, y: 0 }] }] })).toThrow();
  });
  test("rifiuta pagine o elementi doppi, pagine vuote e nomi troppo lunghi", () => {
    expect(() => validDeck({ pages: [] })).toThrow();
    expect(() => validDeck({ pages: [{ id: "p", name: "A", items: [] }, { id: "p", name: "B", items: [] }] })).toThrow();
    expect(() => validDeck({ pages: [{ id: "p", name: "A", items: [{ ...key("x"), ...at(0, 0) }, { ...key("x"), ...at(1, 0) }] }] })).toThrow();
    expect(() => validDeck({ pages: [{ id: "p", name: "x".repeat(30), items: [] }] })).toThrow();
  });
  test("tiene colore e 'tieni premuto' solo se validi", () => {
    const d = validDeck({ pages: [{ id: "p", name: "A", items: [{ ...key("a"), ...at(0, 0), color: "#FF7EB6", hold: true }, { ...key("b"), ...at(1, 0), color: "rosso", hold: "sì" }] }] });
    expect(d.pages[0].items[0]).toMatchObject({ color: "#ff7eb6", hold: true });
    expect(d.pages[0].items[1]).not.toHaveProperty("color");
    expect(d.pages[0].items[1]).not.toHaveProperty("hold");
  });
  test("motivo del tasto: solo quelli previsti", () => {
    const d = validDeck({ pages: [{ id: "p", name: "A", items: [{ ...key("a"), ...at(0, 0), pattern: "dots" }, { ...key("b"), ...at(1, 0), pattern: "url(x)" }] }] });
    expect(d.pages[0].items[0]).toMatchObject({ pattern: "dots" });
    expect(d.pages[0].items[1]).not.toHaveProperty("pattern");
  });
  test("un'icona simbolo sconosciuta diventa zap", () => {
    const d = validDeck({ pages: [{ id: "p", name: "A", items: [{ ...key("a"), ...at(0, 0), icon: { kind: "symbol", name: "<script>" } }] }] });
    expect(d.pages[0].items[0]).toMatchObject({ icon: { kind: "symbol", name: "zap" } });
  });
});

describe("action", () => {
  test("app e indirizzi", () => {
    expect(action({ type: "app", bundleId: "dev.zed.Zed", name: "Zed" })).toEqual({ type: "app", bundleId: "dev.zed.Zed", name: "Zed" });
    expect(() => action({ type: "app", bundleId: "a b", name: "x" })).toThrow();
    expect(action({ type: "url", url: "obsidian://open?vault=x" })).toMatchObject({ type: "url" });
    expect(() => action({ type: "url", url: "vercel.com" })).toThrow();
  });
  test("comandi: cartella intera o niente", () => {
    expect(action({ type: "command", command: " npm test ", cwd: "~/code" })).toEqual({ type: "command", command: "npm test", cwd: "~/code" });
    expect(action({ type: "command", command: "ls", cwd: "  " })).toEqual({ type: "command", command: "ls" });
    expect(() => action({ type: "command", command: "ls", cwd: "code" })).toThrow();
    expect(() => action({ type: "command", command: "  " })).toThrow();
  });
  test("musica, volume, sistema: solo i valori previsti", () => {
    expect(action({ type: "media", what: "next" })).toEqual({ type: "media", what: "next" });
    expect(() => action({ type: "media", what: "rewind" })).toThrow();
    expect(() => action({ type: "volume", what: 50 })).toThrow();
    expect(() => action({ type: "system", what: "shutdown" })).toThrow();
    expect(() => action({ type: "boh" })).toThrow();
  });
  test("agenti", () => {
    expect(action({ type: "agent-new", projectId: "p-1", agentId: "claude" })).toEqual({ type: "agent-new", projectId: "p-1", agentId: "claude" });
    expect(action({ type: "agent-prompt", sessionId: "s1", text: "vai", mode: "x" })).toMatchObject({ mode: "send" });
    expect(() => action({ type: "agent-prompt", sessionId: "../x", text: "vai" })).toThrow();
  });
});

describe("defaultDeck", () => {
  test("solo le app installate; musica e volume in seconda riga; spegni schermo da tenere premuto", () => {
    const d = defaultDeck([
      { bundleId: "dev.zed.Zed", name: "Zed" },
      { bundleId: "com.madda.ghostex.host", name: "Ghostex" },
    ]);
    const items = d.pages[0].items as Record<string, unknown>[];
    const atCell = (x: number, y: number) => items.find((i) => i.x === x && i.y === y);
    expect([atCell(0, 0)?.label, atCell(1, 0)?.label]).toEqual(["Ghostex", "Zed"]);
    expect(atCell(2, 0)).toBeUndefined();
    expect(atCell(0, 1)?.action).toEqual({ type: "media", what: "toggle" });
    expect(atCell(5, 2)).toMatchObject({ hold: true, action: { type: "system", what: "displaySleep" } });
    expect(() => validDeck(d)).not.toThrow();
  });
});
