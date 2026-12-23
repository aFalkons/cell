// Spostare i progetti nella Plancia, nell'ordine che vuoi tu (Board.tsx). Tenendo premuta una card si entra in
// "Sposta i progetti" e la card si stacca: la trascini dove vuoi e le altre le fanno posto, e vicino ai bordi la
// fila scorre da sola. Dentro "Sposta" le card si trascinano subito, senza tenere premuto; un tocco la sceglie
// per le frecce (step), che la scambiano con la vicina a sinistra, a destra, sopra o sotto (sull'iPad le file
// sono due). L'ordine scelto resta (cell.boardOrder); "Automatico" torna a quello per urgenza.
// Lo usa anche la home (screens/Sessions.tsx, "Sistema le card"): lì la griglia scorre in verticale con la pagina,
// le card hanno misure diverse, e tenendo premuto si apre il menu; se poi muovi il dito la card si stacca.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

export type Dir = "left" | "right" | "up" | "down";
type Box = { l: number; t: number; w: number; h: number };
type Drag = {
  id: string;
  pointerId: number;
  /** dove è iniziata la pressione e dove è il dito adesso (coordinate dello schermo) */
  sx: number;
  sy: number;
  x: number;
  y: number;
  /** il punto della card dove l'hai presa (coordinate della fila) */
  gx: number;
  gy: number;
  active: boolean;
  /** tenuta premuta (hold "menu"): il menu è aperto, e muovendo il dito da qui la card si stacca */
  held: { x: number; y: number } | null;
  /** una prova di scambio saltata durante la pausa dopo uno scambio: si rifà appena finisce */
  retry: boolean;
  timer: number;
};
export type ArrangeOpts = {
  /** "pick" (Plancia): tenendo premuto la card si stacca. "menu" (home): tenendo premuto si apre il menu della
   *  card (lo apre lei), e se poi muovi il dito il menu si chiude (onLift) e la card si stacca. */
  hold?: "pick" | "menu";
  /** la card si stacca dal suo posto */
  onLift?: (id: string) => void;
  /** chi scorre mentre trascini vicino ai bordi: la fila stessa (x, Plancia) o la pagina che la contiene (y, home) */
  axis?: "x" | "y";
};

/** quanto tenere premuto: per entrare in "Sposta", e dentro "Sposta" per prendere una card */
const HOLD = 450;
const HOLD_ARRANGING = 180;
/** oltre questo il dito sta scorrendo la fila, non tenendo premuto */
const SLOP = 12;
/** dentro "Sposta" le card non scorrono la fila (touch-action: none): basta muovere il dito e la card si stacca */
const DRAG_START = 6;
/** vicino ai bordi la fila scorre da sola, fino a EDGE_SPEED px per fotogramma */
const EDGE = 64;
const EDGE_SPEED = 16;
/** dopo uno scambio una breve pausa, e la card appena scavalcata non si riscavalca finché il dito non si sposta:
 *  con card di misure diverse la griglia si riassesta e sotto il dito può finire di nuovo quella di prima */
const QUIET = 120;
const BACK_SLOP = 32;

const reduced = () => document.documentElement.dataset.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches;

/** L'ordine salvato applicato alla lista: chi non c'è ancora (un progetto nuovo) va in fondo, nel suo ordine. */
export function applyOrder<T>(list: T[], idOf: (x: T) => string, order: string[] | null): T[] {
  if (!order?.length) return list;
  const at = new Map(order.map((id, i) => [id, i]));
  return list
    .map((x, i) => ({ x, k: at.get(idOf(x)) ?? order.length + i }))
    .sort((a, b) => a.k - b.k)
    .map((r) => r.x);
}

export function useArrange(ids: string[], commit: (ids: string[]) => void, opts: ArrangeOpts = {}) {
  const { hold = "pick", axis = "x" } = opts;
  const onLiftRef = useRef(opts.onLift);
  onLiftRef.current = opts.onLift;
  const [arranging, setArrangingState] = useState(false);
  const arrangingRef = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  /** l'ordine mentre trascini (si salva quando lasci la card) */
  const [live, setLive] = useState<string[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [avail, setAvail] = useState<Record<Dir, boolean>>({
    left: false,
    right: false,
    up: false,
    down: false,
  });
  const [twoRows, setTwoRows] = useState(false);
  const order = live ?? ids;
  const orderRef = useRef(order);
  orderRef.current = order;
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const row = useRef<HTMLDivElement | null>(null);
  const drag = useRef<Drag | null>(null);
  /** le posizioni prima di un cambio d'ordine, per far scivolare le card al loro nuovo posto */
  const flip = useRef<{ boxes: Map<string, Box>; skip: string | null } | null>(null);
  const raf = useRef(0);
  /** chi scorre in verticale (axis y): la pagina attorno alla griglia */
  const scroller = useRef<HTMLElement | null>(null);
  const quietUntil = useRef(0);
  const lastSwap = useRef<{ with: string; x: number; y: number } | null>(null);

  const setArranging = (on: boolean) => {
    arrangingRef.current = on;
    setArrangingState(on);
    if (!on) setSelected(null);
  };

  const cards = () => [...(row.current?.querySelectorAll<HTMLElement>(":scope > [data-pid]") ?? [])];
  const cardEl = (id: string) => cards().find((e) => e.dataset.pid === id) ?? null;
  // offsetLeft/Top non contano le trasformazioni: la posizione vera nella griglia, anche mentre le card scivolano
  const boxes = () =>
    new Map(
      cards().map((e) => [
        e.dataset.pid!,
        {
          l: e.offsetLeft,
          t: e.offsetTop,
          w: e.offsetWidth,
          h: e.offsetHeight,
        },
      ]),
    );
  const toRow = (x: number, y: number) => {
    const r = row.current!.getBoundingClientRect();
    return {
      x: x - r.left - row.current!.clientLeft + row.current!.scrollLeft,
      y: y - r.top - row.current!.clientTop + row.current!.scrollTop,
    };
  };

  /** la card presa segue il dito (in verticale resta fra la prima e l'ultima fila) */
  const follow = () => {
    const d = drag.current;
    if (!d?.active || !row.current) return;
    const all = boxes();
    const me = all.get(d.id);
    const e = cardEl(d.id);
    if (!me || !e) return;
    const p = toRow(d.x, d.y);
    const tops = [...all.values()].map((b) => b.t);
    const top = Math.min(Math.max(p.y - d.gy, Math.min(...tops)), Math.max(...tops));
    // nella griglia della home la card resta fra i bordi a destra e a sinistra (anche ingrandita del 4%)
    const m = me.w * 0.02;
    const left = axis === "y" ? Math.min(Math.max(p.x - d.gx, m), Math.max(m, row.current.clientWidth - me.w - m)) : p.x - d.gx;
    e.style.transform = `translate(${left - me.l}px, ${top - me.t}px) scale(1.04)`;
    if (Date.now() < quietUntil.current) return void (d.retry = true);
    d.retry = false;
    // sotto il dito c'è un'altra card: la presa prende il suo posto e le altre scorrono
    let target: string | null = null;
    for (const [id, b] of all) if (id !== d.id && p.x >= b.l && p.x < b.l + b.w && p.y >= b.t && p.y < b.t + b.h) target = id;
    if (!target) return;
    const last = lastSwap.current;
    if (last && last.with === target && Math.hypot(p.x - last.x, p.y - last.y) < BACK_SLOP) return;
    const list = orderRef.current;
    const from = list.indexOf(d.id);
    const to = list.indexOf(target);
    if (from < 0 || to < 0 || from === to) return;
    const next = list.slice();
    next.splice(from, 1);
    next.splice(to, 0, d.id);
    flip.current = { boxes: all, skip: d.id };
    lastSwap.current = { with: target, x: p.x, y: p.y };
    quietUntil.current = Date.now() + QUIET;
    orderRef.current = next;
    setLive(next);
  };

  // dopo un cambio d'ordine: ogni card parte da dov'era e scivola al suo posto nuovo; la presa resta sotto il dito
  useLayoutEffect(() => {
    const f = flip.current;
    if (f) {
      flip.current = null;
      if (!reduced()) {
        const now = boxes();
        for (const e of cards()) {
          const id = e.dataset.pid!;
          const a = f.boxes.get(id);
          const b = now.get(id);
          if (id === f.skip || !a || !b || (a.l === b.l && a.t === b.t)) continue;
          e.style.transition = "none";
          e.style.transform = `translate(${a.l - b.l}px, ${a.t - b.t}px)`;
          void e.offsetWidth;
          e.style.transition = "transform 220ms cubic-bezier(0.2, 0.9, 0.3, 1)";
          e.style.transform = "";
          e.addEventListener("transitionend", () => (e.style.transition = ""), {
            once: true,
          });
        }
      }
      follow();
    }
    // le frecce che portano da qualche parte, per la card scelta; due file se qualcuna sta più in basso
    const all = boxes();
    setTwoRows([...all.values()].some((b) => b.t > 4));
    const me = selected ? all.get(selected) : undefined;
    setAvail({
      left: !!me && neighbor(all, selected!, "left") != null,
      right: !!me && neighbor(all, selected!, "right") != null,
      up: !!me && neighbor(all, selected!, "up") != null,
      down: !!me && neighbor(all, selected!, "down") != null,
    });
  }, [order.join(","), selected, arranging]); // eslint-disable-line react-hooks/exhaustive-deps

  /** vicino ai bordi la fila (o la pagina) scorre da sola, e intanto la presa resta sotto il dito */
  const tick = () => {
    const d = drag.current;
    const r = row.current;
    if (!d?.active || !r) return;
    const sc = axis === "y" ? scroller.current : r;
    if (sc) {
      const box = sc.getBoundingClientRect();
      const a = axis === "y" ? d.y - box.top : d.x - box.left;
      const b = axis === "y" ? box.bottom - d.y : box.right - d.x;
      const v = a < EDGE ? -EDGE_SPEED * (1 - Math.max(0, a) / EDGE) : b < EDGE ? EDGE_SPEED * (1 - Math.max(0, b) / EDGE) : 0;
      if (v) {
        const before = axis === "y" ? sc.scrollTop : sc.scrollLeft;
        if (axis === "y") sc.scrollTop += v;
        else sc.scrollLeft += v;
        if ((axis === "y" ? sc.scrollTop : sc.scrollLeft) !== before) follow();
      }
    }
    if (d.retry && Date.now() >= quietUntil.current) follow();
    raf.current = requestAnimationFrame(tick);
  };

  /** il primo antenato che scorre in verticale (la lista della home) */
  const findScroller = (el: HTMLElement) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY;
      if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p;
    }
    return (document.scrollingElement as HTMLElement | null) ?? null;
  };

  /** hold "menu": tenuta premuta, il menu si apre (lo apre la card); la pagina non deve scorrere sotto il dito */
  const holdOnly = () => {
    const d = drag.current;
    if (!d || d.active || !row.current) return;
    d.held = { x: d.x, y: d.y };
    try {
      // il menu copre la pagina: col mouse i movimenti andrebbero a lui, non alla griglia
      row.current.setPointerCapture(d.pointerId);
    } catch {}
  };

  const pickUp = () => {
    const d = drag.current;
    if (!d || d.active || !row.current) return;
    const me = boxes().get(d.id);
    if (!me) return;
    d.active = true;
    onLiftRef.current?.(d.id);
    if (axis === "y") scroller.current = findScroller(row.current);
    lastSwap.current = null;
    quietUntil.current = 0;
    // la presa è dove il dito ha toccato la card: muovendosi poi la card lo segue senza saltare
    const p = toRow(d.sx, d.sy);
    d.gx = p.x - me.l;
    d.gy = p.y - me.t;
    try {
      row.current.setPointerCapture(d.pointerId);
    } catch {}
    navigator.vibrate?.(15);
    setArranging(true);
    setSelected(d.id);
    setPicked(d.id);
    setLive(orderRef.current.slice());
    follow();
    raf.current = requestAnimationFrame(tick);
  };

  /** lasci la card: torna al suo posto (scivolando) e l'ordine si salva */
  const drop = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    clearTimeout(d.timer);
    cancelAnimationFrame(raf.current);
    if (d.held && !d.active)
      try {
        row.current?.releasePointerCapture(d.pointerId);
      } catch {}
    if (!d.active) return;
    const e = cardEl(d.id);
    if (e) {
      e.style.transition = reduced() ? "none" : "transform 200ms cubic-bezier(0.2, 0.9, 0.3, 1)";
      e.style.transform = "";
      setTimeout(() => (e.style.transition = ""), 220);
    }
    try {
      row.current?.releasePointerCapture(d.pointerId);
    } catch {}
    setPicked(null);
    const final = orderRef.current;
    setLive(null);
    // presa e lasciata dov'era: l'ordine non diventa "tuo" per niente
    if (final.join("\n") !== idsRef.current.join("\n")) commitRef.current(final);
  };

  // mentre trascini la fila non deve scorrere sotto il dito (React aggiunge touchmove passivo: serve quello vero).
  // Attaccato una volta sola alla fila, non a ogni disegno: Safari decide all'inizio del tocco se può fermarlo.
  const stopScroll = useRef((e: TouchEvent) => {
    if ((drag.current?.active || drag.current?.held) && e.cancelable) e.preventDefault();
  });
  const setRow = useCallback((el: HTMLDivElement | null) => {
    row.current?.removeEventListener("touchmove", stopScroll.current);
    row.current = el;
    el?.addEventListener("touchmove", stopScroll.current, { passive: false });
  }, []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const rowProps = {
    ref: setRow,
    onPointerDown: (e: ReactPointerEvent) => {
      if (drag.current || (e.pointerType === "mouse" && e.button !== 0)) return;
      const card = (e.target as Element).closest<HTMLElement>("[data-pid]");
      if (!card || card.parentElement !== row.current) return;
      drag.current = {
        id: card.dataset.pid!,
        pointerId: e.pointerId,
        sx: e.clientX,
        sy: e.clientY,
        x: e.clientX,
        y: e.clientY,
        gx: 0,
        gy: 0,
        active: false,
        held: null,
        retry: false,
        timer: window.setTimeout(arrangingRef.current ? pickUp : hold === "menu" ? holdOnly : pickUp, arrangingRef.current ? HOLD_ARRANGING : HOLD),
      };
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointerId) return;
      d.x = e.clientX;
      d.y = e.clientY;
      if (d.active) return follow();
      const moved = Math.hypot(d.x - d.sx, d.y - d.sy);
      // dentro "Sposta" trascinare stacca subito la card; tenuta premuta (menu aperto) si stacca muovendo il dito
      if ((arrangingRef.current && moved > DRAG_START) || (d.held && Math.hypot(d.x - d.held.x, d.y - d.held.y) > SLOP)) {
        clearTimeout(d.timer);
        return pickUp();
      }
      // si è mosso prima del tempo: sta scorrendo la fila
      if (!arrangingRef.current && !d.held && moved > SLOP) {
        clearTimeout(d.timer);
        drag.current = null;
      }
    },
    onPointerUp: drop,
    onPointerCancel: drop,
    // Android: la pressione lunga diventa un "contextmenu", a volte prima del nostro tempo
    onContextMenu: (e: ReactMouseEvent) => {
      const d = drag.current;
      if (!d && !arrangingRef.current) return;
      e.preventDefault();
      if (d && !d.active) {
        clearTimeout(d.timer);
        if (hold === "menu" && !arrangingRef.current) holdOnly();
        else pickUp();
      }
    },
  };

  /** la card scelta si scambia con la vicina in quella direzione */
  const step = (dir: Dir) => {
    if (!selected) return;
    const all = boxes();
    const other = neighbor(all, selected, dir);
    if (!other) return;
    const list = orderRef.current.slice();
    const a = list.indexOf(selected);
    const b = list.indexOf(other);
    if (a < 0 || b < 0) return;
    [list[a], list[b]] = [list[b], list[a]];
    flip.current = { boxes: all, skip: null };
    commitRef.current(list);
    requestAnimationFrame(() =>
      cardEl(selected)?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: reduced() ? "auto" : "smooth",
      }),
    );
  };

  return {
    order,
    arranging,
    arrangingRef,
    setArranging,
    selected,
    setSelected,
    picked,
    rowProps,
    step,
    avail,
    twoRows,
  };
}

/**
 * La card accanto in quella direzione: nella stessa fila (sinistra, destra) o nella stessa colonna (sopra, sotto).
 * Con card di misure diverse (la home) basta che si sovrappongano in altezza o in larghezza.
 */
function neighbor(all: Map<string, Box>, id: string, dir: Dir): string | null {
  const me = all.get(id);
  if (!me) return null;
  let best: string | null = null;
  let dist = Infinity;
  for (const [k, b] of all) {
    if (k === id) continue;
    const sameRow = Math.min(b.t + b.h, me.t + me.h) - Math.max(b.t, me.t) > 4;
    const sameCol = Math.min(b.l + b.w, me.l + me.w) - Math.max(b.l, me.l) > 4;
    const d =
      dir === "left"
        ? sameRow
          ? me.l - b.l
          : -1
        : dir === "right"
          ? sameRow
            ? b.l - me.l
            : -1
          : dir === "up"
            ? sameCol
              ? me.t - b.t
              : -1
            : sameCol
              ? b.t - me.t
              : -1;
    if (d > 0 && d < dist) {
      dist = d;
      best = k;
    }
  }
  return best;
}
