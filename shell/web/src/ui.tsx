// Primitive dell'interfaccia: testata, bottoni a icona, foglio dal basso, menu di azioni, campo di testo,
// conferma, avvisi. (window.prompt/confirm non funzionano nella WebView senza WebChromeClient: servono i nostri.)
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./icons";

// ------------------------------------------------------------------ livelli chiusi da Indietro

/** Fogli e menu aperti, dal più vecchio al più nuovo: il tasto Indietro chiude prima l'ultimo. */
const layers: (() => void)[] = [];

/** Chiude il livello in cima (foglio, menu). true se ce n'era uno. Lo toglie subito dalla pila:
 *  il componente si smonta solo al prossimo render. */
export function closeTopLayer(): boolean {
  const close = layers.pop();
  if (!close) return false;
  close();
  return true;
}

export function closeAllLayers() {
  while (closeTopLayer());
}

/**
 * Registra un livello che il tasto Indietro deve chiudere finché è montato. Quando `again` cambia il livello si
 * rimette in cima alla pila (la Plancia lo usa a ogni cambio di sezione).
 */
export function useBackLayer(onClose: () => void, active = true, again?: unknown) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    if (!active) return;
    const close = () => ref.current();
    layers.push(close);
    return () => {
      const i = layers.lastIndexOf(close);
      if (i >= 0) layers.splice(i, 1);
    };
  }, [active, again]);
}

// ------------------------------------------------------------------ testata e bottoni

/** Testata di ogni schermata: Indietro, titolo e sottotitolo, azioni a destra. */
export function ScreenHeader({ title, meta, back, actions }: { title: ReactNode; meta?: ReactNode; back?: () => void; actions?: ReactNode }) {
  return (
    <header className="session-head">
      {back && (
        <button className="back" onClick={back} aria-label="Indietro">
          <Icon name="back" size={22} />
        </button>
      )}
      <div className="session-head-body">
        <div className="session-title">{title}</div>
        {meta && <div className="session-meta">{meta}</div>}
      </div>
      {actions}
    </header>
  );
}

export function IconButton({ icon, label, onClick, disabled, accent }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean; accent?: boolean }) {
  return (
    <button className={`icon-btn small${accent ? " accent" : ""}`} onClick={onClick} disabled={disabled} aria-label={label} title={label}>
      <Icon name={icon} />
    </button>
  );
}

/** Segnaposto mentre i dati arrivano dal Mac: la pagina non salta quando compaiono. */
export function Skeleton({ rows = 4, kind = "row" }: { rows?: number; kind?: "row" | "file" | "line" }) {
  return (
    <div className={`skeleton ${kind}`} role="status" aria-label="Carico…">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skel" style={{ animationDelay: `${i * 90}ms`, ...(kind === "line" ? { width: `${55 + ((i * 37) % 40)}%` } : {}) }} />
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ fogli

/**
 * Foglio dal basso. Si chiude con Indietro, toccando fuori o trascinando giù la maniglia o il titolo
 * (solo lì: nel resto del foglio il dito scorre il contenuto e tocca i bottoni).
 */
/**
 * I fogli aperti da un widget (o dalla Home orizzontale) si disegnano sopra la Plancia, in fondo alla pagina: dentro,
 * in Chrome (il telefono), il riquadro del widget li terrebbe chiusi nelle sue misure.
 */
export const SheetOut = createContext(false);

export function Sheet({ title, onClose, children }: { title?: string; onClose: () => void; children: ReactNode }) {
  useBackLayer(onClose);
  const sheet = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; t: number; dy: number } | null>(null);
  const grab = (e: React.PointerEvent) => {
    if (!(e.target as HTMLElement).closest(".sheet-grab, .sheet-title, .sheet-subtitle")) return;
    drag.current = { y: e.clientY, t: performance.now(), dy: 0 };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = sheet.current;
    if (!d || !el) return;
    d.dy = Math.max(0, e.clientY - d.y);
    el.style.transition = "none";
    el.style.transform = `translateY(${d.dy}px)`;
  };
  const release = () => {
    const d = drag.current;
    const el = sheet.current;
    drag.current = null;
    if (!d || !el) return;
    const speed = d.dy / Math.max(1, performance.now() - d.t); // px/ms
    if (d.dy > 90 || (d.dy > 24 && speed > 0.5)) return onClose();
    el.style.transition = "transform 200ms cubic-bezier(0.2, 0.9, 0.3, 1)";
    el.style.transform = "";
  };
  const out = useContext(SheetOut);
  const view = (
    <div className={`sheet-backdrop${out ? " out" : ""}`} onClick={onClose}>
      <div ref={sheet} className="sheet" onClick={(e) => e.stopPropagation()} onPointerDown={grab} onPointerMove={move} onPointerUp={release} onPointerCancel={release}>
        <div className="sheet-grab">
          <div className="sheet-handle" />
        </div>
        {title && <div className="sheet-title">{title}</div>}
        {children}
      </div>
    </div>
  );
  return out ? createPortal(view, document.body) : view;
}

/**
 * Una voce di menu. keepOpen: l'azione apre un altro foglio al posto di questo (chi la chiama gestisce la chiusura).
 * disabled + hint: la voce resta visibile e dice perché non si può.
 */
export type Action = {
  label: string;
  onPick: () => void;
  icon?: IconName;
  hint?: string;
  danger?: boolean;
  hidden?: boolean;
  disabled?: boolean;
  keepOpen?: boolean;
};

/** "-" tra le voci = separatore (quelli doppi o ai bordi spariscono da soli). tiles = fila di tessere rapide in cima. */
export function ActionSheet({
  title,
  subtitle,
  actions,
  tiles,
  onClose,
}: {
  title: string;
  subtitle?: string;
  actions: (Action | "-")[];
  tiles?: Action[];
  onClose: () => void;
}) {
  const pick = (a: Action) => {
    if (a.disabled) return;
    if (!a.keepOpen) onClose();
    a.onPick();
  };
  const shown = actions.filter((a) => a === "-" || !a.hidden);
  const rows = shown.filter((a, i) => a !== "-" || (i > 0 && i < shown.length - 1 && shown[i - 1] !== "-"));
  const tileList = tiles?.filter((t) => !t.hidden) ?? [];
  return (
    <Sheet onClose={onClose}>
      <div className="sheet-title">{title}</div>
      {subtitle && <div className="sheet-subtitle">{subtitle}</div>}
      {tileList.length > 0 && (
        <div className="sheet-tiles" style={{ gridTemplateColumns: `repeat(${Math.min(tileList.length, 4)}, 1fr)` }}>
          {tileList.map((t) => (
            <button key={t.label} className="sheet-tile" disabled={t.disabled} onClick={() => pick(t)}>
              {t.icon && <Icon name={t.icon} size={22} />}
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      )}
      <div className="sheet-actions">
        {rows.map((a, i) =>
          a === "-" ? (
            <div key={`sep${i}`} className="sheet-sep" />
          ) : (
            <button key={a.label} className={a.danger ? "danger" : ""} disabled={a.disabled} onClick={() => pick(a)}>
              {a.icon && <Icon name={a.icon} />}
              <span className="action-text">
                <span>{a.label}</span>
                {a.hint && <small>{a.hint}</small>}
              </span>
            </button>
          ),
        )}
      </div>
    </Sheet>
  );
}

export function PromptSheet({
  title,
  initial = "",
  confirm = "Salva",
  onSubmit,
  onClose,
}: {
  title: string;
  initial?: string;
  confirm?: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => input.current?.focus(), 250);
    return () => clearTimeout(t);
  }, []);
  const submit = () => {
    if (!value.trim()) return;
    onClose();
    onSubmit(value.trim());
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <input ref={input} className="field" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
      <div className="sheet-row">
        <button className="btn" onClick={onClose}>
          Annulla
        </button>
        <button className="btn primary" disabled={!value.trim()} onClick={submit}>
          {confirm}
        </button>
      </div>
    </Sheet>
  );
}

export function ConfirmSheet({
  title,
  detail,
  confirm,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  detail?: string;
  confirm: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={title} onClose={onClose}>
      {detail && <p className="sheet-detail">{detail}</p>}
      <div className="sheet-row">
        <button className="btn" onClick={onClose}>
          Annulla
        </button>
        <button
          className={`btn ${danger ? "danger" : "primary"}`}
          onClick={() => {
            onClose();
            onConfirm();
          }}
        >
          {confirm}
        </button>
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ avvisi

type Toast = { id: number; text: string; error?: boolean };
const ToastContext = createContext<(text: string, error?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback((text: string, error = false) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 5000 : 2500);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast${t.error ? " error" : ""}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** Esegue un'azione verso l'hub mostrando l'esito come avviso. */
export function useRunner() {
  const toast = useToast();
  return useCallback(
    async (work: () => Promise<unknown>, ok?: string) => {
      try {
        await work();
        if (ok) toast(ok);
        return true;
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), true);
        return false;
      }
    },
    [toast],
  );
}

// ------------------------------------------------------------------ pressione lunga

/** Tocco: onTap. Pressione di 450 ms senza muoversi: onLong (e il tocco viene ignorato). */
export function useLongPress(onLong: () => void, onTap: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      fired.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      clear();
      timer.current = setTimeout(() => {
        fired.current = true;
        navigator.vibrate?.(15);
        onLong();
      }, 450);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    // Su Android Chromium la pressione lunga diventa un "contextmenu" (e può annullare il timer)
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      clear();
      if (!fired.current) {
        fired.current = true;
        onLong();
      }
    },
    onClick: () => {
      if (!fired.current) onTap();
    },
  };
}
