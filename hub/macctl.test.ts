import { expect, test } from "bun:test";
import { parseLrc, parsePs } from "./macctl.ts";

test("processi da ps: pid, utente, cpu, memoria in byte, nome con spazi", () => {
  const out = `  PID USER   %CPU    RSS COMM
  812 utente   42.5 204800 Google Chrome Helper (Renderer)
    1 root      0.1   9000 launchd
  oops riga storta`;
  expect(parsePs(out, "utente")).toEqual([
    { pid: 812, mine: true, cpu: 42.5, mem: 204800 * 1024, name: "Google Chrome Helper (Renderer)" },
    { pid: 1, mine: false, cpu: 0.1, mem: 9000 * 1024, name: "launchd" },
  ]);
});

test("testi LRC: più tempi per riga, ordinati, metadati ignorati", () => {
  const lrc = "[ar:Neon Harbor]\n[00:12.50]Prima riga\n[01:02.00][00:30.00]Ritornello\n[00:45.10]";
  expect(parseLrc(lrc)).toEqual([
    { t: 12.5, line: "Prima riga" },
    { t: 30, line: "Ritornello" },
    { t: 45.1, line: "" },
    { t: 62, line: "Ritornello" },
  ]);
});
