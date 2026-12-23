import { describe, expect, test } from "bun:test";
import { parseBattery, parseDf, parseNetstat, parseUsage, parseVmStat, planLabel } from "./status.ts";

describe("quote di Claude", () => {
  test("forma nuova: limits", () => {
    const l = parseUsage({
      limits: [
        { kind: "session", percent: 34, resets_at: "2026-11-26T23:00:00Z" },
        { kind: "weekly_all", percent: 12.5, resets_at: "2026-11-30T08:00:00Z" },
        { kind: "weekly_scoped", percent: 3, scope: { model: { display_name: "Opus" } } },
      ],
    });
    expect(l.map((x) => [x.kind, x.label, x.percent])).toEqual([
      ["session", "5 ore", 34],
      ["weekly", "Settimana", 12.5],
      ["weekly_model", "Settimana · Opus", 3],
    ]);
    expect(l[0].resetsAt).toBe(Date.parse("2026-11-26T23:00:00Z"));
    expect(l[2].resetsAt).toBeNull();
  });
  test("forma vecchia: five_hour / seven_day", () => {
    const l = parseUsage({ five_hour: { utilization: 61, resets_at: "2026-11-26T23:00:00Z" }, seven_day: { utilization: 20 }, seven_day_opus: null });
    expect(l.map((x) => [x.label, x.percent, x.windowSec])).toEqual([
      ["5 ore", 61, 18000],
      ["Settimana", 20, 604800],
    ]);
  });
  test("risposta strana: nessun limite, nessun errore", () => {
    expect(parseUsage(null)).toEqual([]);
    expect(parseUsage({ limits: "boh" })).toEqual([]);
  });
  test("nome del piano", () => {
    expect(planLabel("max", "default_claude_max_20x")).toBe("Max 20x");
    expect(planLabel("pro", null)).toBe("Pro");
    expect(planLabel(undefined, undefined)).toBe("Claude");
  });
});

describe("stato del Mac", () => {
  test("memoria da vm_stat", () => {
    const out = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     3670.
Pages wired down:                             129368.
Pages purgeable:                                  18.
Anonymous pages:                              324310.
Pages occupied by compressor:                 399820.`;
    const m = parseVmStat(out, 36 * 2 ** 30)!;
    expect(m.used).toBe((324310 - 18 + 129368 + 399820) * 16384);
    expect(parseVmStat("niente", 100)).toBeNull();
  });
  test("batteria da pmset", () => {
    expect(parseBattery("Now drawing from 'AC Power'\n -InternalBattery-0 (id=22741091)\t69%; charging; 0:25 remaining present: true")).toEqual({ percent: 69, charging: true, plugged: true });
    expect(parseBattery("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t40%; discharging; 3:10 remaining present: true")).toEqual({ percent: 40, charging: false, plugged: false });
    expect(parseBattery("Now drawing from 'AC Power'")).toBeNull();
  });
  test("rete da netstat: solo en*, una riga per interfaccia, con o senza indirizzo", () => {
    const out = `Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                       4563099     0 17654173738  4563099     0 17654173738     0
en0        1500  <Link#11>   aa:bb:cc:dd:ee:ff  1000     0     500000      900     0     200000     0
en0        1500  192.168.1     192.168.1.20     1000     -     500000      900     -     200000     -
en1        1500  <Link#12>                         10     0       1000       10     0       2000     0`;
    expect(parseNetstat(out)).toEqual({ rx: 501000, tx: 202000 });
    expect(parseNetstat("Name Mtu\nlo0 16384 <Link#1> 1 0 2 3 0 4 0")).toBeNull();
  });
});

test("disco da df -k", () => {
  expect(parseDf("Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s5 482797652 300000000 180000000 63% 1 2 1% /System/Volumes/Data")).toEqual({ used: (482797652 - 180000000) * 1024, total: 482797652 * 1024 });
  expect(parseDf("")).toBeNull();
});
