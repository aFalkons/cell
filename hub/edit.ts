/**
 * Modifica al volo di un file di testo del progetto, dal telefono (vista divisa del telefono girato).
 *
 * gxserver i file li legge (hub/project.ts) ma non li scrive: qui si scrive direttamente sul disco del Mac.
 * Gli stessi limiti della lettura e qualcuno in più:
 * - il percorso è relativo e resta dentro la cartella del progetto: niente "..", percorsi assoluti o file nascosti;
 * - niente collegamenti simbolici lungo il percorso, e il percorso vero (realpath) deve stare dentro il progetto;
 * - solo file di testo UTF-8 che esistono già, al massimo 1 MB (non si creano file nuovi da qui);
 * - il telefono manda il testo che aveva letto (`base`): se intanto il file è cambiato sul Mac non si sovrascrive
 *   niente (409) e glielo si dice;
 * - si scrive in un file a parte e poi si rinomina, con gli stessi permessi: se l'hub si spegne a metà, il file
 *   vecchio resta intero. Le righe che finivano con CRLF continuano a finire così.
 *
 *   POST /api/projects/:id/file { path, base, text } → { ok, size }
 */

import { chmodSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { BadRequest } from "./gx.ts";
import { inventory } from "./inventory.ts";

/** Il file è cambiato sul Mac dopo che il telefono l'ha letto: diventa un 409. */
export class Conflict extends Error {}

export const MAX_EDIT = 1_000_000;

/** Il percorso assoluto di `path` dentro `root`, oppure un errore se esce dal progetto o passa da un collegamento. */
export function resolveInside(root: string, path: string): string {
  if (typeof path !== "string" || !path || path.length > 1024 || path.includes("\0") || isAbsolute(path) || path.includes("\\")) {
    throw new BadRequest("percorso non valido");
  }
  const parts = path.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || p.startsWith("."))) throw new BadRequest("percorso non valido");
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    throw new BadRequest("cartella del progetto non trovata");
  }
  let cur = realRoot;
  for (const p of parts) {
    cur = join(cur, p);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      throw new BadRequest("file non trovato");
    }
    if (st.isSymbolicLink()) throw new BadRequest("è un collegamento simbolico: da qui non si modifica");
  }
  const real = realpathSync(cur);
  const rel = relative(realRoot, real);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new BadRequest("percorso fuori dal progetto");
  return real;
}

/** Salva `text` al posto di `base` nel file `path` del progetto in `root`. */
export function saveText(root: string, path: string, base: unknown, text: unknown): { ok: true; size: number } {
  if (typeof text !== "string" || typeof base !== "string") throw new BadRequest("testo mancante");
  if (Buffer.byteLength(text) > MAX_EDIT) throw new BadRequest("file troppo grande per modificarlo dal telefono (oltre 1 MB)");
  const abs = resolveInside(root, path);
  const st = lstatSync(abs);
  if (!st.isFile()) throw new BadRequest("non è un file");
  if (st.size > MAX_EDIT) throw new BadRequest("file troppo grande per modificarlo dal telefono (oltre 1 MB)");
  const buf = readFileSync(abs);
  const cur = buf.toString("utf8");
  if (buf.includes(0) || !Buffer.from(cur, "utf8").equals(buf)) throw new BadRequest("non è un file di testo UTF-8: da qui non si modifica");
  // la textarea del telefono trasforma CRLF in LF: il confronto e la scrittura tengono quello del file
  const crlf = cur.includes("\r\n");
  const norm = (s: string) => s.replace(/\r\n/g, "\n");
  if (norm(cur) !== norm(base)) throw new Conflict("Il file è cambiato sul Mac mentre lo modificavi: ricaricalo e rifai la modifica");
  const out = crlf ? norm(text).replace(/\n/g, "\r\n") : text;
  if (out === cur) return { ok: true, size: buf.length };
  const mode = st.mode & 0o7777;
  const tmp = join(dirname(abs), `.${basename(abs)}.cell-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(tmp, out, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, abs);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return { ok: true, size: Buffer.byteLength(out) };
}

export async function saveFile(projectId: string, b: Record<string, unknown>) {
  const project = (await inventory()).projects.find((p) => p.id === projectId);
  if (!project?.path) throw new BadRequest("progetto sconosciuto");
  return saveText(project.path, String(b.path ?? ""), b.base, b.text);
}
