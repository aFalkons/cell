import { homedir } from "node:os";
import { join } from "node:path";

/** Dove l'hub tiene le sue cose: dispositivi, chiavi, tasti, avvisi. CELL_CONFIG la sposta (le prove con un secondo hub). */
export const CONFIG = process.env.CELL_CONFIG ?? join(homedir(), ".config/cell-agent");

/** La prima lingua di `defaults read -g AppleLanguages`, in due lettere: "(\n  "it-IT",\n …)" → "it". */
export function parseLanguages(text: string): string | null {
  const m = /^\s*\(\s*"?([a-z]{2,3})(?=[-_"\s,)])/i.exec(text);
  return m ? m[1].toLowerCase() : null;
}

let lang: string | null | undefined;
/** La lingua del Mac: la dettatura la usa quando WHISPER_LANG non dice altro. null se non si legge. */
export function macLanguage(): string | null {
  if (lang !== undefined) return lang;
  try {
    lang = parseLanguages(Bun.spawnSync(["defaults", "read", "-g", "AppleLanguages"], { stdout: "pipe", stderr: "ignore" }).stdout.toString());
  } catch {
    lang = null;
  }
  return lang;
}
