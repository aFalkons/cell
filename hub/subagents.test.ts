import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toItems } from "./chat.ts";
import { listSubagents, parseTail, stateOf, subagentIdsByToolUse } from "./subagents.ts";

const line = (o: unknown) => JSON.stringify(o);
const asst = (content: unknown[], stop: string | null) => line({ type: "assistant", message: { role: "assistant", stop_reason: stop, content } });
const user = (content: unknown) => line({ type: "user", message: { role: "user", content } });

describe("parseTail", () => {
  test("a metà: l'ultimo passo è uno strumento, non ha finito", () => {
    const t = parseTail([
      user("trova i file"),
      asst([{ type: "text", text: "Cerco." }], "tool_use"),
      asst([{ type: "tool_use", name: "Bash", input: { command: "ls -la\nsecond" } }], "tool_use"),
      line({ type: "attachment" }),
    ]);
    expect(t).toEqual({ ended: false, last: { tool: "Bash", text: "ls -la" }, result: null });
  });

  test("risultato dello strumento ancora da leggere: al lavoro", () => {
    const t = parseTail([asst([{ type: "tool_use", name: "Read", input: { file_path: "/a/b.ts" } }], "tool_use"), user([{ type: "tool_result", content: "…" }])]);
    expect(t?.ended).toBe(false);
    expect(t?.last).toEqual({ tool: "Read", text: "/a/b.ts" });
  });

  test("davanti: finisce con una risposta normale", () => {
    const t = parseTail([asst([{ type: "tool_use", name: "Grep", input: { pattern: "x" } }], "tool_use"), user([{ type: "tool_result", content: "" }]), asst([{ type: "text", text: "## Fatto\nTutto ok" }], "end_turn")]);
    expect(t).toEqual({ ended: true, last: { tool: null, text: "## Fatto Tutto ok" }, result: "## Fatto\nTutto ok" });
  });

  test("in sottofondo: consegna il resoconto con SubagentHandback", () => {
    const t = parseTail([
      asst([{ type: "tool_use", name: "Bash", input: { command: "echo due" } }], "tool_use"),
      user([{ type: "tool_result", content: "due" }]),
      asst([{ type: "tool_use", name: "SubagentHandback", input: { message: "fatto" } }], "tool_use"),
      user([{ type: "tool_result", content: [{ type: "text", text: '{"success":true}' }] }]),
    ]);
    expect(t).toEqual({ ended: true, last: { tool: "Bash", text: "echo due" }, result: "fatto" });
  });

  test("ripreso con un messaggio nuovo dopo la risposta: di nuovo al lavoro", () => {
    const t = parseTail([asst([{ type: "text", text: "Fatto" }], "end_turn"), user("ora fai anche questo")]);
    expect(t?.ended).toBe(false);
  });

  test("righe rotte o senza messaggi: niente", () => {
    expect(parseTail(['{"type":"assist', line({ type: "attachment" }), ""])).toBeNull();
  });
});

describe("stateOf", () => {
  test("finito, al lavoro, fermo", () => {
    expect(stateOf(true, 0, true)).toBe("done");
    expect(stateOf(false, 10_000, false)).toBe("work");
    // un comando lungo: zitto da 5 minuti ma la sessione lavora ancora
    expect(stateOf(false, 5 * 60_000, true)).toBe("work");
    // la sessione è stata interrotta: il subagente è rimasto a metà
    expect(stateOf(false, 5 * 60_000, false)).toBe("stopped");
  });
});

describe("file di Claude", () => {
  const home = mkdtempSync(join(tmpdir(), "cell-sub-"));
  process.env.CLAUDE_CONFIG_DIR = home;
  const uuid = "11111111-2222-3333-4444-555555555555";
  const proj = join(home, "projects", "-Users-x-code-demo");
  const dir = join(proj, uuid, "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(proj, `${uuid}.jsonl`), "");
  writeFileSync(join(dir, "agent-aaa111.meta.json"), line({ agentType: "Explore", description: "Cerca i test", toolUseId: "toolu_1", spawnDepth: 1, requestShape: "background", model: "haiku" }));
  writeFileSync(join(dir, "agent-aaa111.jsonl"), [line({ type: "user", timestamp: "2026-12-13T10:00:00.000Z", message: { content: "vai" } }), asst([{ type: "tool_use", name: "Glob", input: { pattern: "**/*.test.ts" } }], "tool_use")].join("\n") + "\n");
  writeFileSync(join(dir, "agent-bbb222.meta.json"), line({ agentType: "general-purpose", description: "Scrive il report", toolUseId: "toolu_2", parentAgentId: "aaa111", spawnDepth: 2 }));
  writeFileSync(join(dir, "agent-bbb222.jsonl"), asst([{ type: "text", text: "Report pronto" }], "end_turn") + "\n");

  test("elenco: prima chi lavora, con descrizione, tipo, genitore e risultato", () => {
    const list = listSubagents(uuid, "/Users/x/code/demo");
    expect(list.map((s) => [s.id, s.state, s.description, s.parentId, s.background])).toEqual([
      ["aaa111", "work", "Cerca i test", null, true],
      ["bbb222", "done", "Scrive il report", "aaa111", false],
    ]);
    expect(list[0].startedAt).toBe(Date.parse("2026-12-13T10:00:00.000Z"));
    expect(list[0].last).toEqual({ tool: "Glob", text: "**/*.test.ts" });
    expect(list[1].result).toBe("Report pronto");
  });

  test("anche senza il percorso del progetto (si cerca la cartella)", () => {
    expect(listSubagents(uuid).length).toBe(2);
    expect(listSubagents("99999999-0000-0000-0000-000000000000")).toEqual([]);
    expect(listSubagents("../../etc")).toEqual([]);
  });

  test("chiamata Agent → subagente: dal risultato o, se lavora ancora, dal meta", () => {
    expect(subagentIdsByToolUse(uuid).get("toolu_1")).toBe("aaa111");
    const items = toItems(
      [
        { id: "m1", role: "assistant", blocks: [{ type: "tool-call", name: "Agent", callId: "toolu_1", input: { description: "Cerca i test" } }] },
        { id: "m2", role: "assistant", blocks: [{ type: "tool-call", name: "Agent", callId: "toolu_9", input: { description: "Altro" } }] },
        { id: "m3", role: "tool", blocks: [{ type: "tool-result", callId: "toolu_9", output: `${"x".repeat(5000)}\nagentId: a9f9f9f9f9 (use SendMessage…)` }] },
      ],
      subagentIdsByToolUse(uuid),
    );
    expect(items.map((i) => (i.kind === "tool" ? i.agentId : null))).toEqual(["aaa111", "a9f9f9f9f9"]);
  });
});
