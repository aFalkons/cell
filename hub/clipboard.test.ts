import { expect, test } from "bun:test";
import { latestClip, looksSecret } from "./clipboard.ts";

test("i segreti copiati dal terminale non partono", () => {
  for (const t of [
    "sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789AB",
    "github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz",
    "xoxb-1234567890-abcdefghij",
    "AKIAIOSFODNN7EXAMPLE",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    "-----BEGIN OPENSSH PRIVATE KEY-----\nabc",
    "export API_KEY=abc123",
    "DATABASE_PASSWORD = hunter2",
  ])
    expect(looksSecret(t)).toBe(true);
  for (const t of ["npm run deploy", "https://vercel.com/dashboard", "Ciao, ci vediamo alle 10", "skip-the-intro", "il token di accesso è scaduto"])
    expect(looksSecret(t)).toBe(false);
});

test("l'ultima copia dal Mac: solo se accesi, non in pausa e negli ultimi 2 minuti", () => {
  const now = 1_000_000_000;
  const list = [
    { seq: 1, text: "prima", at: now - 60_000 },
    { seq: 2, text: "seconda", at: now - 30_000 },
  ];
  const on = { fromMac: true, pausedUntil: 0 };
  expect(latestClip(on, list, now)).toEqual(list[1]);
  expect(latestClip({ ...on, pausedUntil: now - 1 }, list, now)).toEqual(list[1]);
  // in tutti gli altri casi torna il motivo, mai il testo
  expect(latestClip({ ...on, fromMac: false }, list, now)).toContain("spenti");
  expect(latestClip({ ...on, pausedUntil: now + 1000 }, list, now)).toContain("pausa");
  expect(latestClip(on, list, now + 3 * 60_000)).toContain("niente di recente");
  expect(latestClip(on, [], now)).toContain("niente di recente");
});
