// Test del salvataggio dei file dal telefono: tutto in una cartella temporanea, mai in un progetto vero.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Conflict, MAX_EDIT, saveText } from "./edit.ts";

let root: string;
let outside: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cell-edit-"));
  outside = mkdtempSync(join(tmpdir(), "cell-fuori-"));
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs", "note.md"), "# Note\nprima\n");
  writeFileSync(join(outside, "segreto.txt"), "non toccare\n");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("salvare un file del progetto", () => {
  test("dalla versione giusta si salva, senza file temporanei in giro", () => {
    expect(saveText(root, "docs/note.md", "# Note\nprima\n", "# Note\ndopo\n")).toEqual({ ok: true, size: 12 });
    expect(readFileSync(join(root, "docs", "note.md"), "utf8")).toBe("# Note\ndopo\n");
    expect(readdirSync(join(root, "docs"))).toEqual(["note.md"]);
  });

  test("se il file è cambiato sul Mac non si sovrascrive", () => {
    writeFileSync(join(root, "docs", "note.md"), "# Note\ncambiata sul Mac\n");
    expect(() => saveText(root, "docs/note.md", "# Note\nprima\n", "dal telefono")).toThrow(Conflict);
    expect(readFileSync(join(root, "docs", "note.md"), "utf8")).toBe("# Note\ncambiata sul Mac\n");
  });

  test("i permessi restano quelli di prima", () => {
    const f = join(root, "docs", "run.sh");
    writeFileSync(f, "echo uno\n");
    chmodSync(f, 0o755);
    saveText(root, "docs/run.sh", "echo uno\n", "echo due\n");
    expect(statSync(f).mode & 0o777).toBe(0o755);
  });

  test("CRLF resta CRLF anche se il telefono manda LF", () => {
    const f = join(root, "win.txt");
    writeFileSync(f, "a\r\nb\r\n");
    saveText(root, "win.txt", "a\r\nb\r\n", "a\nb\nc\n");
    expect(readFileSync(f, "utf8")).toBe("a\r\nb\r\nc\r\n");
  });

  test("fuori dal progetto, nascosti e assoluti: no", () => {
    for (const p of ["../x", "docs/../../x", "/etc/hosts", ".env", "docs/.segreto", "", "docs//note.md", "docs\\note.md"]) {
      expect(() => saveText(root, p, "", "x")).toThrow();
    }
  });

  test("niente collegamenti simbolici, nemmeno a una cartella", () => {
    symlinkSync(join(outside, "segreto.txt"), join(root, "link.txt"));
    symlinkSync(outside, join(root, "fuori"));
    expect(() => saveText(root, "link.txt", "non toccare\n", "preso")).toThrow("collegamento simbolico");
    expect(() => saveText(root, "fuori/segreto.txt", "non toccare\n", "preso")).toThrow("collegamento simbolico");
    expect(readFileSync(join(outside, "segreto.txt"), "utf8")).toBe("non toccare\n");
  });

  test("solo file di testo che esistono, fino a 1 MB", () => {
    expect(() => saveText(root, "nuovo.md", "", "x")).toThrow("file non trovato");
    expect(() => saveText(root, "docs", "", "x")).toThrow("non è un file");
    writeFileSync(join(root, "img.bin"), Buffer.from([0xff, 0xd8, 0x00, 0x01]));
    expect(() => saveText(root, "img.bin", "", "x")).toThrow("UTF-8");
    expect(() => saveText(root, "docs/note.md", "# Note\nprima\n", "x".repeat(MAX_EDIT + 1))).toThrow("1 MB");
  });
});
