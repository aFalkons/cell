// Tasti della Plancia, stile Stream Deck: pagine da 6 × 3 celle che si scorrono
// col dito, con tasti (una cella) e widget (più celle: musica, meteo, quote, agenti…).
// - Un tocco esegue sul Mac; i tasti "delicati" (spegni schermo, un comando) si tengono premuti.
// - Tenendo premuto un tasto lo modifichi; "Modifica" permette di spostare tasti e widget trascinandoli, di
//   aggiungerne toccando il + negli spazi vuoti e di gestire le pagine.
// - I tasti di musica, volume e microfono mostrano lo stato vero del Mac (useAudio).
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons";
import { PromptSheet, ConfirmSheet, Sheet, useBackLayer, useToast } from "../ui";
import { COLS, KEY_COLORS, ROWS, deckApi, fits, isWidget, latestDeck, newId, occupied, useDeck, type Cell, type Deck, type Item, type Key, type KeyItem, type Page } from "./deckApi";
import type { OpenSection } from "./Desk";
import { PageLive } from "./glance";
import { KeyEditor } from "./KeyEditor";
import { KeyFace, useLive, type Live } from "./KeyFace";
import { PATTERNS, WIDGETS, WidgetBox, widgetDef, type OptionDef } from "./widgets";

const keyStyle = (k: Key): CSSProperties | undefined => (k.color ? ({ "--key": k.color } as CSSProperties) : undefined);

type RunState = "run" | "ok" | "err";

/** Premere un tasto: stato di ognuno (gira, fatto, errore) e messaggi. "Pagina" cambia pagina qui. */
export function useKeyRunner(goPage: (id: string) => void) {
  const toast = useToast();
  const [state, setState] = useState<Record<string, RunState>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const mark = (id: string, s: RunState | null, ms = 0) => {
    clearTimeout(timers.current[id]);
    setState((m) => {
      const n = { ...m };
      if (s) n[id] = s;
      else delete n[id];
      return n;
    });
    if (s && ms) timers.current[id] = setTimeout(() => mark(id, null), ms);
  };
  useEffect(() => () => Object.values(timers.current).forEach(clearTimeout), []);
  const run = async (page: Page, k: Key) => {
    if (k.action.type === "page") return goPage(k.action.pageId);
    navigator.vibrate?.(12);
    mark(k.id, "run");
    try {
      const r = await deckApi.run(page.id, k.id);
      mark(k.id, r.ok ? "ok" : "err", r.ok ? 1100 : 2600);
      // le azioni lente o con un risultato da leggere lo dicono; play, volume, app si vedono già
      const quiet = ["app", "media", "volume", "mic"].includes(k.action.type);
      if (!r.ok) toast(`${k.label || "Tasto"}: ${r.message}${r.output ? ` · ${r.output.split("\n").pop()}` : ""}`, true);
      else if (!quiet && r.message) toast(r.running ? `${k.label}: ${r.message}` : r.message);
    } catch (e) {
      mark(k.id, "err", 2600);
      navigator.vibrate?.([30, 60, 30]);
      toast(`${k.label || "Tasto"}: ${e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message}`, true);
    }
  };
  return { state, run };
}

const HOLD_MS = 650;
const LONG_MS = 550;

/** Un tasto: tocco = esegue; tenuto = modifica (o esegue, se è un tasto da tenere premuto). */
function KeyButton({ k, live, run, state, onEdit }: { k: Key; live: Live; run: () => void; state?: RunState; onEdit: () => void }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const used = useRef(false);
  const toast = useToast();
  const start = () => {
    used.current = false;
    if (k.hold) {
      setHolding(true);
      timer.current = setTimeout(() => {
        used.current = true;
        setHolding(false);
        run();
      }, HOLD_MS);
    } else {
      timer.current = setTimeout(() => {
        used.current = true;
        navigator.vibrate?.(20);
        onEdit();
      }, LONG_MS);
    }
  };
  const end = (fire: boolean) => {
    clearTimeout(timer.current);
    setHolding(false);
    if (!fire || used.current) return;
    if (k.hold) toast(`Tieni premuto per: ${k.label || "eseguire"}`);
    else run();
  };
  return (
    <button
      className={`dk-key${k.color ? " colored" : ""}${k.pattern ? ` patterned pat-${k.pattern}` : ""}${live.on ? " live-on" : ""}${live.off ? " live-off" : ""}${state ? ` is-${state}` : ""}${holding ? " holding" : ""}${k.hold ? " hold" : ""}`}
      style={keyStyle(k)}
      onPointerDown={start}
      onPointerUp={() => end(true)}
      onPointerLeave={() => end(false)}
      onPointerCancel={() => end(false)}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => e.key === "Enter" && run()}
      aria-label={k.label || "Tasto"}
    >
      <KeyFace k={k} live={live} />
      {k.hold && <i className="dk-key-hold" aria-hidden />}
      {state === "run" && <i className="dk-key-spin" aria-hidden />}
      {state === "ok" && (
        <i className="dk-key-badge ok" aria-hidden>
          <Icon name="check" size={14} />
        </i>
      )}
      {state === "err" && (
        <i className="dk-key-badge err" aria-hidden>
          <Icon name="close" size={14} />
        </i>
      )}
    </button>
  );
}

/** Di quanto si scorre per una pagina: la sua larghezza più lo stacco fra le pagine (column-gap in desk.css). */
const pageStep = (el: HTMLElement) => el.clientWidth + (parseFloat(getComputedStyle(el).columnGap) || 0);

/** Le misure di un tasto grande. */
const KEY_SIZES: [number, number][] = [
  [1, 1],
  [2, 1],
  [1, 2],
  [2, 2],
  [3, 1],
  [3, 2],
];

/** Dove mettere la cosa nuova o quale tasto si sta modificando. */
type Editing = { pageId: string; x: number; y: number; id?: string } | null;

const place = (c: Cell): CSSProperties => ({ gridColumn: `${c.x + 1} / span ${c.w}`, gridRow: `${c.y + 1} / span ${c.h}` });

function useNow(every = 10_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

/** Le celle libere della pagina, per i + in Modifica e i riquadri vuoti fuori. */
function freeCells(items: Item[]): Cell[] {
  const taken = occupied(items);
  const out: Cell[] = [];
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (!taken.has(y * COLS + x)) out.push({ x, y, w: 1, h: 1 });
  return out;
}

/** La pagina chiesta da Parla («apri la pagina dev dei tasti»): subito se i Tasti sono aperti, se no appena si aprono. */
let wantedPage: string | null = null;
export function showDeckPage(id: string) {
  wantedPage = id;
  window.dispatchEvent(new CustomEvent("cell:deck-page"));
}

export function DeckView({ open }: { open: OpenSection }) {
  const { deck, error, update } = useDeck();
  const toast = useToast();
  const now = useNow();
  const [pageId, setPageId] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [adding, setAdding] = useState<Editing>(null);
  const [picking, setPicking] = useState<Editing>(null);
  const [widgetOf, setWidgetOf] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const live = useLive();
  const track = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; dx: number; dy: number; moved: boolean } | null>(null);
  const page = deck?.pages.find((p) => p.id === pageId) ?? deck?.pages[0] ?? null;
  const index = deck && page ? deck.pages.indexOf(page) : 0;
  const goPage = (id: string) => {
    if (!deck?.pages.some((p) => p.id === id)) return toast("Quella pagina non c'è più", true);
    setPageId(id);
    const i = deck.pages.findIndex((p) => p.id === id);
    const el = track.current;
    if (el) el.scrollTo({ left: i * pageStep(el), behavior: "smooth" });
  };
  const { state, run } = useKeyRunner(goPage);
  useEffect(() => {
    if (!deck) return;
    const apply = () => {
      if (!wantedPage) return;
      const id = wantedPage;
      wantedPage = null;
      requestAnimationFrame(() => goPage(id));
    };
    apply();
    window.addEventListener("cell:deck-page", apply);
    return () => window.removeEventListener("cell:deck-page", apply);
  }, [deck]); // eslint-disable-line react-hooks/exhaustive-deps

  // scorrendo col dito si cambia pagina: la linguetta segue
  useEffect(() => {
    const el = track.current;
    if (!el || !deck) return;
    let t: ReturnType<typeof setTimeout>;
    const onScroll = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const i = Math.round(el.scrollLeft / Math.max(1, pageStep(el)));
        const p = deck.pages[i];
        if (p) setPageId(p.id);
      }, 80);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      clearTimeout(t);
    };
  }, [deck, edit]);
  // uscendo da Modifica la striscia delle pagine torna su quella che stavi guardando
  useEffect(() => {
    const el = track.current;
    if (el && !edit) el.scrollLeft = index * pageStep(el);
  }, [edit]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (next: Deck) => {
    try {
      await update(next);
    } catch (e) {
      toast(`Non salvato: ${(e as Error).message}`, true);
    }
  };
  const setItems = (pid: string, items: Item[]) => deck && save({ ...deck, pages: deck.pages.map((p) => (p.id === pid ? { ...p, items } : p)) });
  /** Il widget salva il suo stato: si parte dalla copia più recente (due tocchi veloci non si perdono). */
  const setWidgetOptions = (pid: string, wid: string, patch: Record<string, string | number | boolean>) => {
    const d = latestDeck() ?? deck;
    if (!d) return;
    const pages = d.pages.map((p) =>
      p.id !== pid ? p : { ...p, items: p.items.map((i) => (i.id === wid && isWidget(i) ? { ...i, options: { ...i.options, ...patch } } : i)) },
    );
    void save({ ...d, pages });
  };

  if (!deck || !page)
    return (
      <div className="dk-soon">
        <Icon name="grid" size={34} />
        <b>Tasti</b>
        <span>{error ? `${error}: i tasti compaiono appena il Mac risponde.` : "Carico i tasti dal Mac…"}</span>
      </div>
    );

  // trascinare in Modifica: l'elemento segue il dito e, al rilascio, va dove sta il suo angolo in alto a sinistra
  // se lì c'è posto; due tasti singoli si scambiano
  const cellAt = (px: number, py: number) => {
    const r = grid.current?.getBoundingClientRect();
    if (!r) return null;
    return { x: Math.round(((px - r.left) / r.width) * COLS), y: Math.round(((py - r.top) / r.height) * ROWS) };
  };
  const dragged = drag ? page.items.find((i) => i.id === drag.id) : undefined;
  const target = (() => {
    if (!drag?.moved || !dragged || !grid.current) return null;
    const r = grid.current.getBoundingClientRect();
    const c = cellAt(r.left + (dragged.x / COLS) * r.width + drag.dx, r.top + (dragged.y / ROWS) * r.height + drag.dy);
    return c ? { ...c, w: dragged.w, h: dragged.h } : null;
  })();
  const targetOk = !!target && !!dragged && (fits(occupied(page.items, dragged.id), target) || swapWith(target) !== null);
  function swapWith(t: Cell): Item | null {
    if (!dragged || dragged.w !== 1 || dragged.h !== 1) return null;
    const other = page!.items.find((i) => i.x === t.x && i.y === t.y && i.w === 1 && i.h === 1 && i.id !== dragged.id);
    return other ?? null;
  }
  const drop = () => {
    if (!drag || !dragged) return setDrag(null);
    const was = drag;
    setDrag(null);
    if (!was.moved) {
      if (isWidget(dragged)) setWidgetOf(dragged.id);
      else setEditing({ pageId: page.id, x: dragged.x, y: dragged.y, id: dragged.id });
      return;
    }
    if (!target || (target.x === dragged.x && target.y === dragged.y)) return;
    if (fits(occupied(page.items, dragged.id), target)) return void setItems(page.id, page.items.map((i) => (i.id === dragged.id ? { ...i, x: target.x, y: target.y } : i)));
    const other = swapWith(target);
    if (!other) return toast("Lì non c'è posto");
    void setItems(page.id, page.items.map((i) => (i.id === dragged.id ? { ...i, x: other.x, y: other.y } : i.id === other.id ? { ...i, x: dragged.x, y: dragged.y } : i)));
  };

  const addPage = () => {
    const p: Page = { id: newId("p"), name: `Pagina ${deck.pages.length + 1}`, items: [] };
    void save({ ...deck, pages: [...deck.pages, p] });
    setPageId(p.id);
  };

  const renderItem = (pg: Page, it: Item) =>
    isWidget(it) ? (
      <div key={it.id} className="dk-slot dk-widget" style={place(it)}>
        <WidgetBox item={it} pageId={pg.id} now={now} open={open} setOptions={(patch) => setWidgetOptions(pg.id, it.id, patch)} />
      </div>
    ) : (
      <div key={it.id} className={`dk-slot${it.w * it.h > 1 ? " big" : ""}`} style={place(it)}>
        <KeyButton k={it} live={live(it)} state={state[it.id]} run={() => void run(pg, it)} onEdit={() => setEditing({ pageId: pg.id, x: it.x, y: it.y, id: it.id })} />
      </div>
    );

  return (
    <div className={`dk-deck${edit ? " editing" : ""}`}>
      <div className="dk-deck-bar">
        <div className="dk-pages" role="tablist">
          {deck.pages.map((p) => (
            <button
              key={p.id}
              role="tab"
              aria-selected={p.id === page.id}
              className={`dk-page-tab${p.id === page.id ? " on" : ""}`}
              onClick={() => (edit && p.id === page.id ? setRenaming(true) : edit ? setPageId(p.id) : goPage(p.id))}
            >
              {p.name}
              {edit && p.id === page.id && <Icon name="pencil" size={13} />}
            </button>
          ))}
          {edit && deck.pages.length < 12 && (
            <button className="dk-page-tab add" onClick={addPage} aria-label="Nuova pagina">
              <Icon name="plus" size={16} />
            </button>
          )}
        </div>
        {edit && deck.pages.length > 1 && (
          <button className="dk-bar-btn danger" onClick={() => setRemoving(true)} aria-label={`Elimina la pagina ${page.name}`}>
            <Icon name="close" size={16} />
          </button>
        )}
        <button className={`dk-bar-btn dk-edit-btn${edit ? " on" : ""}`} onClick={() => setEdit((e) => !e)}>
          <Icon name={edit ? "check" : "pencil"} size={16} />
          {edit ? "Fine" : "Modifica"}
        </button>
      </div>

      {!edit ? (
        // le pagine una accanto all'altra: si scorrono col dito, si fermano a pagina intera
        <div className="dk-track" ref={track}>
          {deck.pages.map((pg) => (
            // la pagina è il punto d'aggancio dello scorrimento; l'effetto di uscita/entrata sta sulla griglia dentro
            <div key={pg.id} className="dk-page">
              {/* le pagine sono tutte montate: solo i widget di quella che guardi continuano a chiedere dati al Mac */}
              <PageLive.Provider value={pg.id === page.id}>
                <div className="dk-grid" aria-label={pg.name}>
                  {pg.items.map((it) => renderItem(pg, it))}
                  {freeCells(pg.items).map((c) => (
                    <div key={`e${c.x}-${c.y}`} className="dk-slot empty" style={place(c)}>
                      <span className="dk-key-blank" />
                    </div>
                  ))}
                </div>
              </PageLive.Provider>
            </div>
          ))}
        </div>
      ) : (
        <div className="dk-grid dk-grid-edit" ref={grid}>
          {page.items.map((it) => {
            const dragging = drag?.id === it.id && drag.moved;
            return (
              <div
                key={it.id}
                className={`dk-slot${isWidget(it) ? " dk-widget" : it.w * it.h > 1 ? " big" : ""}${dragging ? " dragging" : ""}`}
                style={{ ...place(it), ...(dragging ? { transform: `translate(${drag!.dx}px, ${drag!.dy}px)` } : {}) }}
                onPointerDown={(e) => {
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  setDrag({ id: it.id, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moved: false });
                }}
                onPointerMove={(e) => setDrag((d) => (d && d.id === it.id ? { ...d, dx: e.clientX - d.x, dy: e.clientY - d.y, moved: d.moved || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 } : d))}
                onPointerUp={drop}
                onPointerCancel={() => setDrag(null)}
              >
                {isWidget(it) ? (
                  <span className="dk-widget-edit">
                    <Icon name={widgetDef(it.widget)?.icon ?? "grid"} size={26} />
                    <b>{widgetDef(it.widget)?.name ?? it.widget}</b>
                    <small>
                      {it.w} × {it.h}
                    </small>
                  </span>
                ) : (
                  <span className={`dk-key${it.color ? " colored" : ""}${it.pattern ? ` patterned pat-${it.pattern}` : ""}`} style={keyStyle(it)}>
                    <KeyFace k={it} />
                  </span>
                )}
              </div>
            );
          })}
          {freeCells(page.items).map((c) => (
            <div key={`e${c.x}-${c.y}`} className="dk-slot empty" style={place(c)}>
              <button className="dk-key-add" onClick={() => setAdding({ pageId: page.id, x: c.x, y: c.y })} aria-label="Aggiungi qui">
                <Icon name="plus" size={22} />
              </button>
            </div>
          ))}
          {target && dragged && <div className={`dk-drop${targetOk ? "" : " bad"}`} style={place(target)} aria-hidden />}
        </div>
      )}

      {adding && (
        <Sheet title="Cosa metti qui?" onClose={() => setAdding(null)}>
          <div className="dk-add-choice">
            <button
              onClick={() => {
                setEditing(adding);
                setAdding(null);
              }}
            >
              <Icon name="zap" size={26} />
              <b>Un tasto</b>
              <span>Apre un'app, un sito, un Comando Rapido, un comando; musica, volume, agenti…</span>
            </button>
            <button
              onClick={() => {
                setPicking(adding);
                setAdding(null);
              }}
            >
              <Icon name="grid" size={26} />
              <b>Un widget</b>
              <span>Un riquadro più grande: musica, meteo, quote di Claude, stato del Mac, agenti, oggi…</span>
            </button>
          </div>
        </Sheet>
      )}

      {picking && (
        <WidgetPicker
          page={deck.pages.find((p) => p.id === picking.pageId)!}
          at={picking}
          onClose={() => setPicking(null)}
          onPick={(type, w, h) => {
            const p = deck.pages.find((x) => x.id === picking.pageId)!;
            setPicking(null);
            const defaults = widgetDef(type)?.defaults;
            void setItems(p.id, [...p.items, { id: newId("w"), kind: "widget", widget: type, x: picking.x, y: picking.y, w, h, ...(defaults ? { options: defaults } : {}) }]);
          }}
        />
      )}

      {widgetOf &&
        (() => {
          const it = page.items.find((i) => i.id === widgetOf);
          if (!it || !isWidget(it)) return null;
          const def = widgetDef(it.widget);
          const free = occupied(page.items, it.id);
          return (
            <Sheet title={def?.name ?? "Widget"} onClose={() => setWidgetOf(null)}>
              <p className="sheet-detail">{def?.desc ?? ""}</p>
              {def?.options?.length ? <WidgetOptions defs={def.options} values={it.options ?? {}} onChange={(patch) => setWidgetOptions(page.id, it.id, patch)} /> : null}
              <div className="ke-section-title">Colore e motivo</div>
              <div className="ke-colors wd-colors">
                <button className={`ke-color none${!it.color ? " on" : ""}`} onClick={() => void setItems(page.id, page.items.map((i) => (i.id === it.id ? { ...i, color: undefined } : i)))} aria-label="Nessun colore" />
                {KEY_COLORS.map((c) => (
                  <button key={c} className={`ke-color${it.color === c ? " on" : ""}`} style={{ background: c }} onClick={() => void setItems(page.id, page.items.map((i) => (i.id === it.id ? { ...i, color: c } : i)))} aria-label={`Colore ${c}`} />
                ))}
              </div>
              <div className="ke-chips wd-patterns">
                {PATTERNS.map(([k, label]) => (
                  <button key={k || "none"} className={`chip${(it.options?.pattern ?? "") === k ? " on" : ""}`} onClick={() => setWidgetOptions(page.id, it.id, { pattern: k })}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="ke-section-title">Misura</div>
              <div className="dk-sizes">
                {(def?.sizes ?? [[it.w, it.h]]).map(([w, h]) => {
                  const ok = fits(free, { x: it.x, y: it.y, w, h });
                  return (
                    <button
                      key={`${w}x${h}`}
                      className={`chip${it.w === w && it.h === h ? " on" : ""}`}
                      disabled={!ok}
                      onClick={() => {
                        setWidgetOf(null);
                        void setItems(page.id, page.items.map((i) => (i.id === it.id ? { ...i, w, h } : i)));
                      }}
                    >
                      {w} × {h}
                    </button>
                  );
                })}
              </div>
              <div className="sheet-row">
                <button
                  className="btn danger"
                  onClick={() => {
                    setWidgetOf(null);
                    void setItems(page.id, page.items.filter((i) => i.id !== it.id));
                  }}
                >
                  Togli il widget
                </button>
                <button className="btn" onClick={() => setWidgetOf(null)}>
                  Fatto
                </button>
              </div>
            </Sheet>
          );
        })()}

      {editing &&
        (() => {
          const p = deck.pages.find((x) => x.id === editing.pageId)!;
          const initial = (editing.id ? p.items.find((i) => i.id === editing.id) : null) as KeyItem | null;
          // le misure del tasto grande che stanno lì, senza toccare gli altri elementi
          const free = occupied(p.items, editing.id);
          const sizes = KEY_SIZES.filter(([w, h]) => fits(free, { x: editing.x, y: editing.y, w, h }));
          return (
            <KeyEditor
              deck={deck}
              pageId={editing.pageId}
              initial={initial && !isWidget(initial) ? initial : null}
              sizes={sizes}
              size={initial ? [initial.w, initial.h] : [1, 1]}
              onClose={() => setEditing(null)}
              onSave={(k, size = [1, 1]) => {
                setEditing(null);
                const rest = p.items.filter((i) => i.id !== (editing.id ?? k?.id));
                void setItems(p.id, k ? [...rest, { ...k, x: editing.x, y: editing.y, w: size[0], h: size[1] }] : rest);
              }}
            />
          );
        })()}
      {renaming && (
        <PromptSheet
          title="Nome della pagina"
          initial={page.name}
          onClose={() => setRenaming(false)}
          onSubmit={(name) => void save({ ...deck, pages: deck.pages.map((p) => (p.id === page.id ? { ...p, name: name.slice(0, 24) } : p)) })}
        />
      )}
      {removing && (
        <ConfirmSheet
          title={`Eliminare "${page.name}"?`}
          detail={`Spariscono anche i suoi ${page.items.length} tasti e widget.`}
          confirm="Elimina"
          danger
          onClose={() => setRemoving(false)}
          onConfirm={() => {
            const pages = deck.pages.filter((p) => p.id !== page.id);
            setPageId(pages[0].id);
            void save({ ...deck, pages });
          }}
        />
      )}
    </div>
  );
}

/** La galleria dei widget: per ognuno le misure che stanno nello spazio libero da quella cella. */
function WidgetPicker({ page, at, onClose, onPick }: { page: Page; at: { x: number; y: number }; onClose: () => void; onPick: (type: string, w: number, h: number) => void }) {
  useBackLayer(onClose);
  const taken = occupied(page.items);
  return createPortal(
    <div className="ke-backdrop" role="dialog" aria-label="Scegli un widget">
      <div className="ke-panel wp-panel">
        <div className="ke-head">
          <button className="ke-x" onClick={onClose} aria-label="Chiudi">
            <Icon name="close" size={20} />
          </button>
          <b>Aggiungi un widget</b>
        </div>
        <div className="wp-list">
          {WIDGETS.map((d, i) => {
            const head = d.group && d.group !== WIDGETS[i - 1]?.group ? <div className="wp-group">{d.group}</div> : null;
            const ok = d.sizes.filter(([w, h]) => fits(taken, { x: at.x, y: at.y, w, h }));
            return [
              head,
              <div key={d.type} className={`wp-item${ok.length ? "" : " off"}`}>
                <Icon name={d.icon} size={24} />
                <span className="wp-text">
                  <b>{d.name}</b>
                  <small>{ok.length ? d.desc : "Qui non c'è abbastanza spazio: libera qualche cella o scegli un altro punto"}</small>
                </span>
                <span className="wp-sizes">
                  {ok.map(([w, h]) => (
                    <button key={`${w}x${h}`} className="chip" onClick={() => onPick(d.type, w, h)}>
                      {w} × {h}
                    </button>
                  ))}
                </span>
              </div>,
            ];
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** In Home: i tasti della prima riga della prima pagina, al loro posto. Un tocco esegue come nella sezione Tasti. */
export function DeckStrip({ onOpen }: { onOpen: () => void }) {
  const { deck } = useDeck();
  const live = useLive();
  const page = deck?.pages[0];
  const { state, run } = useKeyRunner(() => onOpen());
  if (!page) return null;
  const row = Array.from({ length: COLS }, (_, x) => page.items.find((i) => !isWidget(i) && i.y === 0 && i.x === x) as KeyItem | undefined);
  if (!row.some(Boolean)) return null;
  return (
    <div className="dk-strip">
      {row.map((k, i) =>
        k ? (
          <div key={k.id} className="dk-slot">
            <KeyButton k={k} live={live(k)} state={state[k.id]} run={() => void run(page, k)} onEdit={onOpen} />
          </div>
        ) : (
          <div key={`e${i}`} className="dk-slot empty">
            <span className="dk-key-blank" />
          </div>
        ),
      )}
    </div>
  );
}

/** Le opzioni di un widget: si salvano mentre le cambi (i testi quando esci dal campo). */
function WidgetOptions({ defs, values, onChange }: { defs: OptionDef[]; values: Record<string, string | number | boolean>; onChange: (patch: Record<string, string | number | boolean>) => void }) {
  return (
    <div className="wo-list">
      {defs.map((d) => {
        const v = values[d.key];
        if (d.type === "bool")
          return (
            <button key={d.key} className={`ke-switch${v ? " on" : ""}`} role="switch" aria-checked={!!v} onClick={() => onChange({ [d.key]: !v })}>
              <i />
              {d.label}
            </button>
          );
        if (d.type === "select")
          return (
            <div key={d.key} className="wo-field">
              <span>{d.label}</span>
              <div className="ke-chips">
                {d.choices.map(([k, label]) => (
                  <button key={k} className={`chip${String(v ?? d.choices[0][0]) === k ? " on" : ""}`} onClick={() => onChange({ [d.key]: k })}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          );
        return (
          <label key={d.key} className="wo-field">
            <span>{d.label}</span>
            {d.type === "textarea" ? (
              <textarea className="field" defaultValue={String(v ?? "")} placeholder={d.placeholder} onBlur={(e) => e.target.value !== String(v ?? "") && onChange({ [d.key]: e.target.value })} />
            ) : (
              <input
                className="field"
                type={d.type === "number" ? "number" : "text"}
                inputMode={d.type === "number" ? "numeric" : undefined}
                min={d.type === "number" ? d.min : undefined}
                max={d.type === "number" ? d.max : undefined}
                defaultValue={String(v ?? "")}
                placeholder={d.type === "text" ? d.placeholder : undefined}
                onBlur={(e) => {
                  const raw = e.target.value;
                  if (raw === String(v ?? "")) return;
                  onChange({ [d.key]: d.type === "number" ? Number(raw) || 0 : raw });
                }}
              />
            )}
            {"hint" in d && d.hint && <small>{d.hint}</small>}
          </label>
        );
      })}
    </div>
  );
}
