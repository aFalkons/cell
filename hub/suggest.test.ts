import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ignoredBy, wild } from "./suggest.ts";

test("file ignorati: nomi, cartelle, percorsi e asterischi", () => {
  const dir = mkdtempSync(join(tmpdir(), "cell-ignore-"));
  writeFileSync(join(dir, ".gitignore"), "# commento\nnode_modules/\n*.log\n/dist\nshell/android/build/\ndevice/**/*.bin\n!tieni.log\n");
  const ignored = ignoredBy(dir);
  const yes = ["node_modules/", "a/node_modules/x.js", "hub.log", "a/b.log", "dist/", "dist/index.html", "shell/android/build/a.apk", "device/a.bin", "device/x/y/a.bin"];
  const no = ["src/a.ts", "a/dist/x.js", "android/build/a", "catalog.txt", "device/a.txt"];
  expect(yes.filter((p) => !ignored(p))).toEqual([]);
  expect(no.filter(ignored)).toEqual([]);
  rmSync(dir, { recursive: true });
  expect(ignoredBy(dir)("node_modules/")).toBe(false);
});

test("un .gitignore fatto apposta non blocca l'hub", () => {
  expect([wild("server.ts", "s*.ts"), wild("server.ts", "*"), wild("server.ts", "s*.js"), wild("abc", "a**c"), wild("ab", "abc")]).toEqual([true, true, false, true, false]);
  const t = performance.now();
  expect(wild("a".repeat(5000), "*a".repeat(200) + "*b")).toBe(false);
  expect(performance.now() - t).toBeLessThan(500);
});
