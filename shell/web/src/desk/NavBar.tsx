// La barra delle sezioni della Plancia: una lastra di vetro sopra la pagina, su uno dei quattro lati. La pagina non si
// ferma alla barra: card ed elenchi le passano dietro, sfocati, fino al bordo dello schermo. Si sposta trascinandola
// verso un altro lato (lasciandola va al più vicino) o da Aspetto. Il lato sta nell'aspetto di questo dispositivo
// (appearance.ts: nav); in desk.css --pt --pr --pb --pl dicono a ogni sezione quanto spazio copre.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { navSideOf, useAppearance, type NavSide } from "../appearance";
import { useFormFactor } from "../platform";

const SIDES: NavSide[] = ["top", "right", "bottom", "left"];
const NAME: Record<NavSide, string> = { top: "In alto", right: "A destra", bottom: "In basso", left: "A sinistra" };
/** quanto deve muoversi il dito perché sia un trascinamento e non un tocco su una sezione */
const DRAG_PX = 18;

/** Il lato della barra su questo dispositivo, e come cambiarlo. */
export function useNavSide(): [NavSide, (s: NavSide) => void] {
  const { appearance, set } = useAppearance();
  return [navSideOf(appearance, useFormFactor()), (nav) => set({ nav })];
}

/** Il lato più vicino al dito, in proporzione allo schermo: le zone sono i quattro triangoli tra le diagonali. */
function nearest(x: number, y: number): NavSide {
  const d: Record<NavSide, number> = { left: x / innerWidth, right: 1 - x / innerWidth, top: y / innerHeight, bottom: 1 - y / innerHeight };
  return SIDES.reduce((a, b) => (d[b] < d[a] ? b : a));
}

export function NavBar({ side, onSide, children }: { side: NavSide; onSide: (s: NavSide) => void; children: ReactNode }) {
  const bar = useRef<HTMLElement>(null);
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const dragging = useRef(false);
  const swallow = useRef(false); // il clic che chiude il trascinamento non deve aprire la sezione sotto il dito
  const from = useRef<{ x: number; y: number } | null>(null); // dov'era la barra quando l'hai lasciata
  const [target, setTarget] = useState<NavSide | null>(null);

  const center = () => {
    const r = bar.current!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  /** dal punto in cui l'hai lasciata al suo posto, scivolando (niente se le animazioni sono spente) */
  const settle = () => {
    const el = bar.current;
    const a = from.current;
    from.current = null;
    if (!el || !a) return;
    el.style.transform = "";
    const b = center();
    if (document.documentElement.dataset.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.animate([{ transform: `translate(${a.x - b.x}px, ${a.y - b.y}px)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)" });
  };
  useLayoutEffect(settle, [side]); // eslint-disable-line react-hooks/exhaustive-deps

  // la luce sotto la sezione aperta: scivola da una voce all'altra (cambiando lato o misura va al suo posto e basta)
  const glow = useRef<HTMLElement>(null);
  const place = (slide: boolean) => {
    const g = glow.current;
    const on = bar.current?.querySelector<HTMLElement>(".dk-tab.on");
    if (!g || !on) return;
    if (!slide) g.style.transition = "none";
    g.style.width = `${on.offsetWidth}px`;
    g.style.height = `${on.offsetHeight}px`;
    g.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    if (!slide) {
      void g.offsetWidth; // applica la posizione prima di riaccendere la transizione
      g.style.transition = "";
    }
  };
  const placedAt = useRef<NavSide | null>(null);
  useLayoutEffect(() => {
    place(placedAt.current === side);
    placedAt.current = side;
  });
  useEffect(() => {
    const ro = new ResizeObserver(() => place(false));
    ro.observe(bar.current!);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // si segue il dito da window: col mouse un movimento veloce esce dalla barra prima che il trascinamento cominci
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const down = (e: RPointerEvent) => {
    if (!e.isPrimary || e.button !== 0) return;
    stop.current?.();
    swallow.current = false;
    start.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    const up = (ev: PointerEvent) => end(ev, true);
    const cancel = (ev: PointerEvent) => end(ev, false);
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
    stop.current = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      stop.current = null;
    };
  };
  const move = (e: PointerEvent) => {
    const s = start.current;
    const el = bar.current;
    if (!s || !el || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!dragging.current) {
      if (Math.hypot(dx, dy) < DRAG_PX) return;
      dragging.current = true;
    }
    el.style.transform = `translate(${dx}px, ${dy}px) scale(1.03)`;
    setTarget(nearest(e.clientX, e.clientY));
  };
  const end = (e: PointerEvent, drop: boolean) => {
    if (!start.current || e.pointerId !== start.current.id) return;
    stop.current?.();
    start.current = null;
    if (!dragging.current) return;
    dragging.current = false;
    swallow.current = true;
    setTimeout(() => (swallow.current = false), 400);
    from.current = center();
    setTarget(null);
    const to = drop ? nearest(e.clientX, e.clientY) : side;
    if (to === side) settle();
    else onSide(to);
  };

  return (
    <>
      {target && (
        <div className="dk-nav-spots" aria-hidden>
          {SIDES.map((s) => (
            <div key={s} className={`dk-nav-slot at-${s}`}>
              <i className={`dk-nav-spot${s === target ? " on" : ""}`}>{NAME[s]}</i>
            </div>
          ))}
        </div>
      )}
      <div className={`dk-nav-slot at-${side}`}>
        <nav
          ref={bar}
          className={`dk-nav${target ? " dragging" : ""}`}
          aria-label="Sezioni"
          onPointerDown={down}
          onContextMenu={(e) => e.preventDefault()}
          onClickCapture={(e) => {
            if (!swallow.current) return;
            swallow.current = false;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {children}
          <i ref={glow} className="dk-nav-glow" aria-hidden />
        </nav>
      </div>
    </>
  );
}
