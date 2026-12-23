// Widget personali: nota (anche a voce), checklist (si azzera ogni giorno, se vuoi), contatore, respiro, citazione.
// Testo e spunte stanno nelle opzioni del widget, cioè sul Mac (deck.json): non si perdono cambiando telefono o app.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../icons";
import { PromptSheet, Sheet, useBackLayer, useLongPress, useToast } from "../../ui";
import { useDictation } from "../../agenda/dictation";
import { opt, type WidgetProps } from "../widgets";

const today = () => new Date().toLocaleDateString("sv-SE");

// ------------------------------------------------------------------ nota

/** Il foglio per scrivere la nota: a tutto schermo (in orizzontale la tastiera copre metà), col microfono. */
function NoteEditor({ initial, onSave, onClose }: { initial: string; onSave: (t: string) => void; onClose: () => void }) {
  useBackLayer(onClose);
  const toast = useToast();
  const [text, setText] = useState(initial);
  const area = useRef<HTMLTextAreaElement>(null);
  const dict = useDictation(
    (t) => setText((x) => (x.trim() ? `${x.trimEnd()} ${t}` : t)),
    (m) => toast(m, true),
  );
  return createPortal(
    <div className="ke-backdrop" role="dialog" aria-label="Nota">
      <div className="ke-panel wn-panel">
        <div className="ke-head">
          <button className="ke-x" onClick={onClose} aria-label="Chiudi senza salvare">
            <Icon name="close" size={20} />
          </button>
          <b>Nota</b>
          <button className={`ke-x wn-mic${dict.state !== "idle" ? ` ${dict.state}` : ""}`} onClick={() => void dict.toggle()} aria-label={dict.state === "recording" ? "Fine dettatura" : "Detta"}>
            <Icon name={dict.state === "recording" ? "check" : "mic"} size={20} />
          </button>
          <button
            className="btn primary ke-save"
            onClick={() => {
              onSave(text.slice(0, 2000));
              onClose();
            }}
          >
            Salva
          </button>
        </div>
        <textarea ref={area} className="field wn-text" value={text} maxLength={2000} autoFocus={!initial} placeholder="Scrivi o detta…" onChange={(e) => setText(e.target.value)} />
      </div>
    </div>,
    document.body,
  );
}

export function NoteWidget(p: WidgetProps) {
  const text = opt(p, "text", "");
  const [editing, setEditing] = useState(false);
  return (
    <>
      {/* un div e non un button: la nota lunga deve scorrere col dito dentro la card */}
      <div
        className="dk-card wn-note"
        role="button"
        tabIndex={0}
        onClick={() => setEditing(true)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          setEditing(true);
        }}
        aria-label="Modifica la nota"
      >
        {text.trim() ? (
          <span className="wn-body">{text}</span>
        ) : (
          <span className="wd-wait">
            <Icon name="note" size={18} />
            Tocca per scrivere una nota
          </span>
        )}
      </div>
      {editing && <NoteEditor initial={text} onClose={() => setEditing(false)} onSave={(t) => p.setOptions({ text: t })} />}
    </>
  );
}

// ------------------------------------------------------------------ checklist

/** Le voci scritte nelle opzioni: una per riga, senza doppioni (la spunta vale per il testo della voce). */
const linesOf = (t: string) => [...new Set(t.split("\n").map((l) => l.trim()).filter(Boolean))].slice(0, 30);

function CheckItem({ text, done, onToggle, onEdit }: { text: string; done: boolean; onToggle: () => void; onEdit: () => void }) {
  const press = useLongPress(onEdit, onToggle);
  return (
    <button {...press} className={`wc-item${done ? " done" : ""}`} role="checkbox" aria-checked={done}>
      <span className="dk-check">{done && <Icon name="check" size={14} />}</span>
      <span>{text}</span>
    </button>
  );
}

/** Tenendo premuta una voce: la si corregge o la si toglie. */
function CheckEditor({ text, onSave, onRemove, onClose }: { text: string; onSave: (t: string) => void; onRemove: () => void; onClose: () => void }) {
  const [value, setValue] = useState(text);
  const save = () => {
    if (!value.trim()) return;
    onClose();
    onSave(value.replace(/\n/g, " ").trim());
  };
  return (
    <Sheet title="Voce della checklist" onClose={onClose}>
      <input className="field" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} aria-label="Testo della voce" />
      <div className="sheet-row">
        <button
          className="btn danger"
          onClick={() => {
            onClose();
            onRemove();
          }}
        >
          Togli
        </button>
        <button className="btn primary" disabled={!value.trim()} onClick={save}>
          Salva
        </button>
      </div>
    </Sheet>
  );
}

export function ChecklistWidget(p: WidgetProps) {
  const toast = useToast();
  const lines = linesOf(opt(p, "lines", ""));
  const daily = opt(p, "daily", true);
  const day = opt(p, "day", "");
  let done: string[] = [];
  try {
    const saved = daily && day !== today() ? [] : (JSON.parse(opt(p, "done", "[]")) as unknown);
    done = Array.isArray(saved) ? saved.filter((x): x is string => typeof x === "string" && lines.includes(x)) : [];
  } catch {
    done = [];
  }
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const toggle = (l: string) => {
    navigator.vibrate?.(10);
    const next = done.includes(l) ? done.filter((x) => x !== l) : [...done, l];
    p.setOptions({ done: JSON.stringify(next), day: today() });
  };
  const add = (t: string) => {
    const l = t.replace(/\n/g, " ").trim();
    if (lines.includes(l)) return toast("C'è già");
    if (lines.length >= 30) return toast("Al massimo 30 voci", true);
    p.setOptions({ lines: [...lines, l].join("\n") });
  };
  const rename = (from: string, to: string) => {
    if (from === to) return;
    if (lines.includes(to)) return toast("C'è già", true);
    p.setOptions({ lines: lines.map((l) => (l === from ? to : l)).join("\n"), done: JSON.stringify(done.map((l) => (l === from ? to : l))), day: today() });
  };
  const remove = (l: string) => p.setOptions({ lines: lines.filter((x) => x !== l).join("\n"), done: JSON.stringify(done.filter((x) => x !== l)), day: today() });
  const left = lines.length - done.length;
  const all = lines.length > 0 && !left;
  return (
    <div className={`dk-card wc-check${all ? " all" : ""}`}>
      <div className="dk-card-head">
        <Icon name={all ? "check" : "checkSquare"} size={16} />
        <b>{opt(p, "title", "") || "Checklist"}</b>
        <span className="dk-card-more">{lines.length ? (all ? "tutto fatto" : `${done.length} di ${lines.length}`) : ""}</span>
        <button className="wc-add" onClick={() => setAdding(true)} aria-label="Aggiungi una voce">
          <Icon name="plus" size={16} />
        </button>
      </div>
      {lines.length > 0 && (
        <i className="wc-bar" aria-hidden>
          <i style={{ width: `${(done.length / lines.length) * 100}%` }} />
        </i>
      )}
      <div className="wc-list">
        {!lines.length && <span className="dk-muted">Tocca + per aggiungere una voce. Tenendola premuta la cambi o la togli.</span>}
        {lines.map((l) => (
          <CheckItem key={l} text={l} done={done.includes(l)} onToggle={() => toggle(l)} onEdit={() => setEditing(l)} />
        ))}
        {all && (
          <button className="chip wc-again" onClick={() => p.setOptions({ done: "[]", day: today() })}>
            <Icon name="refresh" size={13} /> Ricomincia
          </button>
        )}
      </div>
      {adding && <PromptSheet title="Nuova voce" confirm="Aggiungi" onClose={() => setAdding(false)} onSubmit={add} />}
      {editing != null && <CheckEditor text={editing} onClose={() => setEditing(null)} onSave={(t) => rename(editing, t)} onRemove={() => remove(editing)} />}
    </div>
  );
}

// ------------------------------------------------------------------ contatore

export function CounterWidget(p: WidgetProps) {
  const toast = useToast();
  const value = opt(p, "value", 0);
  const step = opt(p, "step", 1) || 1;
  const label = opt(p, "label", "") || "Contatore";
  const [typing, setTyping] = useState(false);
  const set = (v: number) => {
    navigator.vibrate?.(8);
    // con un passo tipo 0,1 le somme lascerebbero 0,30000000000000004
    p.setOptions({ value: Math.round(v * 1000) / 1000 });
  };
  const text = value.toLocaleString("it-IT", { maximumFractionDigits: 3 });
  return (
    <div className="dk-card wc-counter" style={{ "--len": Math.max(2, text.length) } as CSSProperties}>
      <span className="wc-label">{label}</span>
      <div className="wc-row">
        <button className="mu-btn" onClick={() => set(value - step)} aria-label={`Meno ${step}`}>
          −
        </button>
        <button className="wc-n" onClick={() => setTyping(true)} aria-label={`${label}: ${text}. Scrivi il numero`}>
          {text}
        </button>
        <button className="mu-btn" onClick={() => set(value + step)} aria-label={`Più ${step}`}>
          +
        </button>
      </div>
      {typing && (
        <PromptSheet
          title={label}
          initial={String(value).replace(".", ",")}
          onClose={() => setTyping(false)}
          onSubmit={(t) => {
            const n = Number(t.replace(/\s/g, "").replace(",", "."));
            if (!Number.isFinite(n)) return toast("Scrivi un numero", true);
            set(n);
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ respiro

const PATTERNS: Record<string, [string, number][]> = {
  box: [
    ["Inspira", 4],
    ["Trattieni", 4],
    ["Espira", 4],
    ["Trattieni", 4],
  ],
  "478": [
    ["Inspira", 4],
    ["Trattieni", 7],
    ["Espira", 8],
  ],
  calm: [
    ["Inspira", 5],
    ["Espira", 5],
  ],
};

export function BreatheWidget(p: WidgetProps) {
  const steps = PATTERNS[opt(p, "pattern", "box")] ?? PATTERNS.box;
  const [on, setOn] = useState(false);
  const [t, setT] = useState(0);
  useEffect(() => {
    if (!on) return;
    const start = Date.now();
    const id = setInterval(() => setT((Date.now() - start) / 1000), 100);
    return () => clearInterval(id);
  }, [on]);
  const cycle = steps.reduce((a, [, s]) => a + s, 0);
  let x = t % cycle;
  let i = 0;
  while (x >= steps[i][1]) x -= steps[i++][1];
  const [word, len] = steps[i];
  // il cerchio cresce inspirando e cala espirando; trattenendo resta com'è
  const prev = steps[(i + steps.length - 1) % steps.length][0];
  const big = word === "Inspira" ? x / len : word === "Espira" ? 1 - x / len : prev === "Inspira" ? 1 : 0;
  return (
    <button className="dk-card wb-breathe" onClick={() => setOn((v) => !v)} aria-label={on ? "Ferma" : "Respira"}>
      <span className="wb-circle" style={{ transform: `scale(${0.45 + 0.55 * (on ? big : 0.3)})` }} />
      <b>{on ? word : "Respira"}</b>
      <small>{on ? `${Math.ceil(len - x)}` : "tocca"}</small>
    </button>
  );
}

// ------------------------------------------------------------------ citazione del giorno

const QUOTES: [string, string][] = [
  ["La semplicità è la suprema sofisticazione.", "Leonardo da Vinci"],
  ["Fatti non foste a viver come bruti, ma per seguir virtute e canoscenza.", "Dante Alighieri"],
  ["Chi ha un perché per vivere sopporta quasi ogni come.", "Friedrich Nietzsche"],
  ["Il modo migliore per predire il futuro è inventarlo.", "Alan Kay"],
  ["Prima risolvi il problema, poi scrivi il codice.", "John Johnson"],
  ["La perfezione si raggiunge non quando non c'è più nulla da aggiungere, ma quando non c'è più nulla da togliere.", "Antoine de Saint-Exupéry"],
  ["Non è perché le cose sono difficili che non osiamo, è perché non osiamo che sono difficili.", "Seneca"],
  ["Qualunque cosa tu possa fare, o sognare di fare, incominciala.", "Johann Wolfgang von Goethe"],
  ["Il talento vince le partite, ma il lavoro di squadra vince i campionati.", "Michael Jordan"],
  ["Fai le cose semplici nel modo più semplice possibile, ma non più semplice.", "Albert Einstein"],
  ["Il tempo è la cosa più preziosa che un uomo possa spendere.", "Teofrasto"],
  ["Chi va piano va sano e va lontano.", "proverbio"],
  ["Rendi il codice facile da cancellare, non facile da estendere.", "tef"],
  ["Ogni giorno è una piccola vita.", "Arthur Schopenhauer"],
  ["Il dubbio è l'inizio della conoscenza.", "René Descartes"],
  ["Prima ti ignorano, poi ridono di te, poi ti combattono, poi vinci.", "attribuita a Gandhi"],
  ["Quello che facciamo per noi stessi muore con noi, quello che facciamo per gli altri resta.", "Albert Pike"],
  ["L'unico modo di fare un ottimo lavoro è amare quello che fai.", "Steve Jobs"],
  ["Chi non fa errori non fa niente.", "proverbio"],
  ["Spedisci presto, spedisci spesso.", "proverbio del software"],
  ["La pazienza è amara, ma il suo frutto è dolce.", "Jean-Jacques Rousseau"],
];

export function QuoteWidget(p: WidgetProps) {
  const d = new Date(p.now);
  const n = Math.floor((d.getTime() - d.getTimezoneOffset() * 60_000) / 86_400_000);
  // ogni giorno una frase; toccando si passa alla successiva (domani si riparte da quella del giorno)
  const [more, setMore] = useState({ day: n, k: 0 });
  const k = more.day === n ? more.k : 0;
  const [text, who] = QUOTES[(n + k) % QUOTES.length];
  return (
    <button className="dk-card wq-quote" onClick={() => setMore({ day: n, k: k + 1 })} aria-label={`${text} ${who}. Tocca per un'altra frase`}>
      <span key={k} className="wq-text">
        “{text}”
      </span>
      <small>— {who}</small>
    </button>
  );
}
