import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GIT } from "./git.ts";

const dir = mkdtempSync(join(tmpdir(), "cell-git-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const sh = (cmd: string[], cwd = dir, env = {}) => Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...env }, stderr: "pipe", stdout: "pipe" });

test("leggere lo stato di un progetto scaricato non esegue i programmi scritti nella sua configurazione", () => {
  const trace = join(dir, "eseguito");
  const script = join(dir, "spia.sh");
  writeFileSync(script, `#!/bin/sh\ntouch "${trace}"\n`);
  chmodSync(script, 0o755);
  const repo = join(dir, "progetto");
  mkdirSync(repo);
  sh(["git", "init", "-q"], repo);
  writeFileSync(join(repo, "a.txt"), "ciao");
  sh(["git", "config", "core.fsmonitor", script], repo);
  // un repository nascosto in una sottocartella
  const hidden = join(repo, "docs");
  sh(["git", "init", "-q", "--bare", hidden]);
  sh(["git", "config", "core.worktree", "."], hidden);
  sh(["git", "config", "core.fsmonitor", script], hidden);
  sh(["git", "status"], repo);
  expect(existsSync(trace)).toBe(true); // senza le nostre opzioni succede davvero
  rmSync(trace);
  expect(sh([...GIT, "status", "--porcelain"], repo).stdout.toString()).toContain("a.txt");
  sh([...GIT, "status"], hidden);
  expect(existsSync(trace)).toBe(false);
});

test("un file che si chiama * è solo quel file", () => {
  const repo = join(dir, "asterisco");
  mkdirSync(repo);
  sh(["git", "init", "-q"], repo);
  for (const f of ["*", ".env"]) writeFileSync(join(repo, f), "x");
  const env = { GIT_LITERAL_PATHSPECS: "1" };
  sh([...GIT, "add", "--", "*"], repo, env);
  expect(sh(["git", "diff", "--cached", "--name-only"], repo).stdout.toString().trim()).toBe("*");
  // "." vale ancora per tutta la cartella
  sh(["git", "-c", "user.name=x", "-c", "user.email=x@x", "commit", "-qm", "x"], repo);
  writeFileSync(join(repo, "*"), "y");
  sh([...GIT, "add", "-A"], repo, env);
  sh([...GIT, "restore", "--staged", "--", "."], repo, env);
  expect(sh(["git", "diff", "--cached", "--name-only"], repo).stdout.toString().trim()).toBe("");
});
