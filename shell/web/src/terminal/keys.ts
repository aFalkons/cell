// Sequenze dei tasti della barra (xterm, modalità normale) e modificatori agganciabili.

export type Mods = { ctrl: boolean; alt: boolean; shift: boolean };

/** Codice del modificatore xterm: 1 + shift(1) + alt(2) + ctrl(4). */
const modCode = (m: Mods) => 1 + (m.shift ? 1 : 0) + (m.alt ? 2 : 0) + (m.ctrl ? 4 : 0);

const CSI_LETTER: Record<string, string> = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
const CSI_TILDE: Record<string, string> = { pgup: "5", pgdn: "6" };

export type Key = "esc" | "tab" | "newline" | "up" | "down" | "left" | "right" | "home" | "end" | "pgup" | "pgdn";

export function keySequence(key: Key, m: Mods): string {
  const any = m.ctrl || m.alt || m.shift;
  if (key === "esc") return "\x1b";
  if (key === "newline") return "\n"; // Ctrl-J: a capo senza inviare
  if (key === "tab") return m.shift ? "\x1b[Z" : m.alt ? "\x1b\t" : "\t";
  if (key in CSI_LETTER) return any ? `\x1b[1;${modCode(m)}${CSI_LETTER[key]}` : `\x1b[${CSI_LETTER[key]}`;
  if (key in CSI_TILDE) return any ? `\x1b[${CSI_TILDE[key]};${modCode(m)}~` : `\x1b[${CSI_TILDE[key]}~`;
  return "";
}

/** Un carattere scritto con la tastiera del telefono, con Ctrl/Alt agganciati dalla barra. */
export function withMods(data: string, m: Mods): string {
  let out = data;
  if (m.ctrl && data.length === 1) {
    const c = data.toUpperCase().charCodeAt(0);
    if (c >= 64 && c <= 95) out = String.fromCharCode(c - 64); // Ctrl-A … Ctrl-_
    else if (data === " ") out = "\x00";
    else if (data === "?") out = "\x7f";
  }
  if (m.alt) out = `\x1b${out}`;
  return out;
}
