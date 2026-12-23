/**
 * Terminale di una sessione: un PTY sul Mac con `ghostex attach --session-id … --project-id …`,
 * collegato al telefono da un WebSocket.
 *
 * Protocollo sul WebSocket:
 *  - frame binari: byte grezzi (telefono → tastiera del PTY; hub → output del terminale);
 *  - frame di testo: JSON di controllo dal telefono: {type:"resize",cols,rows} | {type:"visible"} | {type:"hidden"}.
 *
 * Come l'app ufficiale, si scrivono nel PTY le sequenze di zmx (il multiplexer di Ghostex):
 * ZMX_VISIBLE=<righe>,<colonne> quando il terminale è sullo schermo, ZMX_HIDDEN=<righe>,200 quando no,
 * ZMX_REFRESH poco dopo l'attach. E finché il telefono guarda, la sessione resta sveglia.
 */

import type { ServerWebSocket } from "bun";
import { CLEAN_ENV, cli } from "./gx.ts";

const GHOSTEX = process.env.GHOSTEX ?? "ghostex";
const HIDDEN_COLS = 200;
const KEEP_AWAKE_MS = 60_000;

/** who: il dispositivo che lo ha aperto (hub/access.ts); untrack: smette di seguirlo quando il terminale si chiude */
export type TermData = { sessionId: string; projectId: string; cols: number; rows: number; who: string; untrack?: () => void };

type Term = {
  proc: ReturnType<typeof Bun.spawn>;
  cols: number;
  rows: number;
  visible: boolean;
  keepAwake: ReturnType<typeof setInterval>;
  refresh: ReturnType<typeof setTimeout>;
};

const terms = new WeakMap<ServerWebSocket<TermData>, Term>();
const osc = (body: string) => `\x1b]1337;${body}\x07`;
const clampSize = (n: unknown, min: number, max: number, fallback: number) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
};

function holdAwake(t: TermData, release = false) {
  const args = [
    "hold-sessions-awake",
    "--sessions-json",
    JSON.stringify([{ projectId: t.projectId, sessionId: t.sessionId }]),
    "--holder-id",
    `cell-hub-${t.sessionId}`,
    "--ttl-ms",
    "180000",
    "--json",
  ];
  if (release) args.push("--release");
  cli(args).catch(() => {}); // facoltativo: le versioni vecchie potrebbero non averlo
}

function announce(term: Term) {
  const t = term.proc.terminal;
  if (!t) return;
  if (term.visible) {
    t.resize(term.cols, term.rows);
    t.write(osc(`ZMX_VISIBLE=${term.rows},${term.cols}`));
  } else {
    // Nascosto: come l'app ufficiale, si blocca a 200 colonne così zmx non ridisegna per lo schermo piccolo
    t.resize(HIDDEN_COLS, term.rows);
    t.write(osc(`ZMX_HIDDEN=${term.rows},${HIDDEN_COLS}`));
  }
}

export const terminalSocket = {
  open(ws: ServerWebSocket<TermData>) {
    const d = ws.data;
    const proc = Bun.spawn([GHOSTEX, "attach", "--session-id", d.sessionId, "--project-id", d.projectId], {
      env: { ...CLEAN_ENV, TERM: "xterm-256color", COLORTERM: "truecolor" },
      terminal: {
        cols: d.cols,
        rows: d.rows,
        data(_t, bytes) {
          if (ws.readyState === 1) ws.sendBinary(bytes);
        },
      },
    });
    const term: Term = {
      proc,
      cols: d.cols,
      rows: d.rows,
      visible: true,
      keepAwake: setInterval(() => holdAwake(d), KEEP_AWAKE_MS),
      // Dopo l'attach zmx deve ridisegnare per la nostra griglia (l'app lo fa dopo circa 2 s)
      refresh: setTimeout(() => {
        proc.terminal?.write(osc(`ZMX_VISIBLE=${term.rows},${term.cols}`));
        proc.terminal?.write(osc("ZMX_REFRESH"));
      }, 1500),
    };
    terms.set(ws, term);
    holdAwake(d);
    announce(term);
    proc.exited.then((code) => {
      if (ws.readyState === 1) ws.close(1000, `terminale chiuso (${code})`);
    });
  },

  message(ws: ServerWebSocket<TermData>, msg: string | Buffer) {
    const term = terms.get(ws);
    const t = term?.proc.terminal;
    if (!term || !t) return;
    if (typeof msg !== "string") {
      t.write(msg);
      return;
    }
    let c: { type?: string; cols?: number; rows?: number };
    try {
      c = JSON.parse(msg);
    } catch {
      return;
    }
    if (c.type === "resize") {
      term.cols = clampSize(c.cols, 20, 400, term.cols);
      term.rows = clampSize(c.rows, 5, 200, term.rows);
      if (term.visible) announce(term);
    } else if (c.type === "visible" || c.type === "hidden") {
      term.visible = c.type === "visible";
      announce(term);
      if (term.visible) t.write(osc("ZMX_REFRESH"));
    }
  },

  close(ws: ServerWebSocket<TermData>) {
    const term = terms.get(ws);
    if (!term) return;
    clearInterval(term.keepAwake);
    clearTimeout(term.refresh);
    holdAwake(ws.data, true);
    // `ghostex attach` è solo un client: chiuderlo stacca il telefono, la sessione resta viva sul Mac
    term.proc.kill();
    terms.delete(ws);
  },
};

/** Dimensione iniziale dalla query (?cols=&rows=), con limiti ragionevoli. */
export function initialSize(url: URL) {
  return { cols: clampSize(url.searchParams.get("cols"), 20, 400, 80), rows: clampSize(url.searchParams.get("rows"), 5, 200, 24) };
}
