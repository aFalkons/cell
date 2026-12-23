import { expect, test } from "bun:test";
import { programOf } from "./agentTypes.ts";

test("il programma di un agente: la prima parola vera del comando", () => {
  expect(programOf("claude")).toBe("claude");
  expect(programOf("  cursor-agent --yolo")).toBe("cursor-agent");
  expect(programOf("FOO=1 BAR=x codex exec")).toBe("codex");
  expect(programOf("~/bin/mio agente")).toBe("~/bin/mio");
});

test("comandi che non si capiscono: null, così l'agente resta proposto", () => {
  expect(programOf('"${GHOSTEX_CLI_EXECUTABLE:-ghostex}" claude-cloud attach')).toBeNull();
  expect(programOf("")).toBeNull();
  expect(programOf("$(which codex)")).toBeNull();
});
