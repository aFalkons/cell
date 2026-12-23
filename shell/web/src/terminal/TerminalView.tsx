// Il terminale di una sessione: xterm.js collegato con un WebSocket al PTY dell'hub (hub/terminal.ts),
// più la barra dei tasti dell'app ufficiale su Android (due righe, modificatori agganciabili).
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { keySequence, withMods, type Key, type Mods } from "./keys";

const ROWS: { label: string; key?: Key; mod?: keyof Mods }[][] = [
  [{ label: "Esc", key: "esc" }, { label: "Shift", mod: "shift" }, { label: "⏎", key: "newline" }, { label: "Home", key: "home" }, { label: "↑", key: "up" }, { label: "End", key: "end" }, { label: "PgUp", key: "pgup" }],
  [{ label: "Tab", key: "tab" }, { label: "Ctrl", mod: "ctrl" }, { label: "Alt", mod: "alt" }, { label: "←", key: "left" }, { label: "↓", key: "down" }, { label: "→", key: "right" }, { label: "PgDn", key: "pgdn" }],
];
const REPEATS = new Set<Key>(["up", "down", "left", "right", "home", "end", "pgup", "pgdn"]);
const NO_MODS: Mods = { ctrl: false, alt: false, shift: false };

const loadFont = () => {
  try {
    return Number(localStorage.getItem("cell.termFont")) || 12;
  } catch {
    return 12;
  }
};

export function TerminalView({ id }: { id: string }) {
  const box = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const refit = useRef<() => void>(() => {});
  const mods = useRef<Mods>({ ...NO_MODS });
  const [shownMods, setShownMods] = useState<Mods>(NO_MODS);
  const [state, setState] = useState<"connecting" | "open" | "closed">("connecting");
  const [font, setFont] = useState(loadFont);
  const [attempt, setAttempt] = useState(0);

  // Byte grezzi verso il PTY (frame binari); i frame di testo sono riservati ai messaggi di controllo
  const send = (data: string) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(data));
  };
  const clearMods = () => {
    mods.current = { ...NO_MODS };
    setShownMods(NO_MODS);
  };

  useEffect(() => {
    const el = box.current!;
    const term = new Terminal({
      fontSize: font,
      fontFamily: "ui-monospace, 'Roboto Mono', monospace",
      cursorBlink: true,
      scrollback: 2000,
      allowProposedApi: false,
      theme: { background: "#0b0e13", foreground: "#e6edf3", cursor: "#5ec8f2", selectionBackground: "#264f78" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    termRef.current = term;

    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/sessions/${id}/terminal?cols=${term.cols}&rows=${term.rows}`);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;
    ws.onopen = () => setState("open");
    ws.onclose = () => setState("closed");
    ws.onmessage = (e) => term.write(typeof e.data === "string" ? e.data : new Uint8Array(e.data));

    // Tastiera del telefono → PTY, con Ctrl/Alt della barra applicati al carattere successivo
    const input = term.onData((data) => {
      const m = mods.current;
      send(m.ctrl || m.alt ? withMods(data, m) : data);
      if (m.ctrl || m.alt || m.shift) clearMods();
    });

    const resize = () => {
      fit.fit();
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
    };
    refit.current = resize;
    const ro = new ResizeObserver(() => requestAnimationFrame(resize));
    ro.observe(el);
    // App in background o schermo spento: zmx viene avvisato (ZMX_HIDDEN) come fa l'app ufficiale
    const visibility = () => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: document.hidden ? "hidden" : "visible" }));
    };
    document.addEventListener("visibilitychange", visibility);

    return () => {
      document.removeEventListener("visibilitychange", visibility);
      ro.disconnect();
      input.dispose();
      ws.close();
      term.dispose();
      termRef.current = null;
    };
    // font: si cambia senza ricollegarsi (effetto sotto)
  }, [id, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = font;
    try {
      localStorage.setItem("cell.termFont", String(font));
    } catch {}
    // il ResizeObserver non scatta col cambio di font: nuova griglia e avviso al PTY a mano
    refit.current();
  }, [font]);

  // Tasti della barra: un tocco, o tenuti premuti con ripetizione (350 ms, poi ogni 50 ms)
  const repeat = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopRepeat = () => {
    if (repeat.current) clearTimeout(repeat.current);
    repeat.current = null;
  };
  const press = (k: Key) => {
    const fire = () => send(keySequence(k, mods.current));
    fire();
    if (REPEATS.has(k)) {
      const loop = (delay: number) => {
        repeat.current = setTimeout(() => {
          fire();
          loop(50);
        }, delay);
      };
      loop(350);
    } else {
      clearMods();
    }
  };
  const toggle = (m: keyof Mods) => {
    mods.current = { ...mods.current, [m]: !mods.current[m] };
    setShownMods({ ...mods.current });
    termRef.current?.focus();
  };

  return (
    <div className="term">
      <div className="term-tools">
        <span className={`term-state ${state}`}>{state === "open" ? "collegato" : state === "connecting" ? "mi collego…" : "scollegato"}</span>
        {state === "closed" && (
          <button onClick={() => (setState("connecting"), setAttempt((a) => a + 1))}>Ricollega</button>
        )}
        <button onClick={() => setFont((f) => Math.max(8, f - 1))} aria-label="Testo più piccolo">
          A−
        </button>
        <button onClick={() => setFont((f) => Math.min(20, f + 1))} aria-label="Testo più grande">
          A+
        </button>
        <button onClick={() => termRef.current?.focus()}>Tastiera</button>
      </div>
      <div className="term-box" ref={box} onClick={() => termRef.current?.focus()} />
      <div className="keybar">
        {ROWS.map((row, ri) => (
          <div key={ri} className="keyrow">
            {row.map((k) => (
              <button
                key={k.label}
                className={k.mod && shownMods[k.mod] ? "on" : ""}
                onPointerDown={(e) => {
                  e.preventDefault(); // la tastiera del telefono resta aperta
                  if (k.mod) toggle(k.mod);
                  else if (k.key) press(k.key);
                }}
                onPointerUp={stopRepeat}
                onPointerLeave={stopRepeat}
                onPointerCancel={stopRepeat}
              >
                {k.label}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
