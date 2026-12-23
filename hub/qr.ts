/**
 * Un QR, come righe di 0 e 1 (1 = punto nero, col margine bianco intorno). Lo disegna macOS con CoreImage, via osascript:
 * niente dipendenze. null se non riesce: chi lo chiede mostra comunque il codice da scrivere.
 */
const JS = `ObjC.import("CoreImage"); ObjC.import("AppKit");
function run(argv) {
  const f = $.CIFilter.filterWithName("CIQRCodeGenerator");
  f.setValueForKey($(argv[0]).dataUsingEncoding(4), "inputMessage");
  const rep = $.NSBitmapImageRep.alloc.initWithCIImage(f.outputImage), n = Number(rep.pixelsWide), rows = [];
  for (let y = 0; y < n; y++) {
    let r = "";
    for (let x = 0; x < n; x++) r += rep.colorAtXY(x, y).redComponent < 0.5 ? "1" : "0";
    rows.push(r);
  }
  return rows.join("\\n");
}`;

export async function qr(text: string): Promise<string[] | null> {
  try {
    const p = Bun.spawn(["/usr/bin/osascript", "-l", "JavaScript", "-", text], { stdin: new Blob([JS]), stdout: "pipe", stderr: "ignore", timeout: 5000 });
    const rows = (await new Response(p.stdout).text()).trim().split("\n");
    if ((await p.exited) !== 0 || rows.length < 21 || !rows.every((r) => r.length === rows.length && /^[01]+$/.test(r))) return null;
    // CoreImage lascia un punto di margine, ma le fotocamere ne vogliono quattro
    const side = (r: string) => `000${r}000`;
    const blank = "0".repeat(rows.length + 6);
    return [blank, blank, blank, ...rows.map(side), blank, blank, blank];
  } catch {
    return null;
  }
}
