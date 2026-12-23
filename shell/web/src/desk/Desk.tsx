// La Plancia: il telefono girato sulla scrivania.
// Una barra sospesa con le sezioni (Home, Agenti, Tasti, Musica, Oggi), sul lato che vuoi (NavBar.tsx: si trascina),
// e sotto la sezione aperta, a tutto schermo.
// - Agenti è la Board (src/board): resta montata anche quando guardi altro, così chat e terminali già aperti
//   non si richiudono e ricaricano a ogni cambio.
// - Indietro chiude prima ciò che è aperto dentro la sezione, poi torna alla Home.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { View } from "../App";
import { BoardView, setPlanciaClosed, stateOf, useLandscape } from "../board/Board";
import { isTablet } from "../platform";
import { cell } from "../bridge";
import { useInventory } from "../hub";
import { Icon, type IconName } from "../icons";
import { SheetOut, useBackLayer, useToast } from "../ui";
import { useAlarms } from "./alarms";
import { ClipOffer } from "./clip";
import { usePushEvents } from "./pushStore";
import { DeckView, showDeckPage } from "./Deck";
import { Home } from "./Home";
import { MusicView } from "./Music";
import { NavBar, useNavSide } from "./NavBar";
import { startTalk, stopTalk, talkScreen, TalkPanel, useTalk } from "./Talk";
import { TodayView } from "./Today";
import "../styles/desk.css";

export type Section = "home" | "agents" | "deck" | "music" | "today";
/** Apre una sezione; con `agent`, la sezione Agenti su quell'agente (la sua chat). */
export type OpenSection = (s: Section, at?: { agent?: string }) => void;
export const SECTIONS: { id: Section; label: string; icon: IconName }[] = [
  { id: "home", label: "Home", icon: "home" },
  { id: "agents", label: "Agenti", icon: "agent" },
  { id: "deck", label: "Tasti", icon: "grid" },
  { id: "music", label: "Musica", icon: "music" },
  { id: "today", label: "Oggi", icon: "calendar" },
];

const KEY = "cell.desk.section";
function savedSection(): Section {
  try {
    const s = localStorage.getItem(KEY) as Section | null;
    if (s && SECTIONS.some((x) => x.id === s)) return s;
  } catch {
    /* niente memoria: si parte dalla Home */
  }
  return "home";
}

/** Dove portare la Plancia da fuori (Parla, da App.tsx): subito se è aperta, se no appena si apre. */
let wanted: { section: Section; agent?: string | null; page?: string | null } | null = null;
export function showOnDesk(to: { section: Section; agent?: string | null; page?: string | null }) {
  wanted = to;
  window.dispatchEvent(new CustomEvent("cell:desk"));
}

export function Desk({ go }: { go: (v: View) => void }) {
  return useLandscape() ? <DeskView go={go} /> : null;
}

function DeskView({ go }: { go: (v: View) => void }) {
  const [section, setSection] = useState<Section>(savedSection);
  // la Board si monta la prima volta che apri Agenti, poi resta (nascosta quando guardi altro)
  const [boardOn, setBoardOn] = useState(section === "agents");
  /** l'agente da aprire nella sezione Agenti (toccato in Home o in un widget); n: anche lo stesso due volte di fila */
  const [show, setShow] = useState<{ agent: string | null; n: number } | null>(null);
  const open: OpenSection = (s, at) => {
    setSection(s);
    if (at?.agent) setShow((v) => ({ agent: at.agent!, n: (v?.n ?? 0) + 1 }));
    if (s === "agents") setBoardOn(true);
    try {
      localStorage.setItem(KEY, s);
    } catch {
      /* pazienza: alla prossima rotazione si riparte dalla Home */
    }
  };

  useEffect(() => {
    // se stavi scrivendo in verticale, la tastiera si chiude: il campo resterebbe nascosto sotto la Plancia
    (document.activeElement as HTMLElement | null)?.blur?.();
  }, []);

  // timer e pomodori suonano allo scadere da qualunque sezione
  useAlarms();
  // webhook dal Mac (hub/push.ts): le notifiche diventano avvisi; "vai a sezione" chiede 3 secondi di pazienza
  const toast = useToast();
  const [goto, setGoto] = useState<{ section: Section; left: number } | null>(null);
  const lastTouch = useRef(0);
  usePushEvents(
    useCallback(
      (e) => {
        if (e.type === "notify") toast(`${e.note.title ? `${e.note.title}: ` : ""}${e.note.text}`, e.note.level === "err");
        // mai strappare la sezione mentre la stai usando: se l'hai toccata da poco, si propone e basta
        else if (SECTIONS.some((x) => x.id === e.section)) setGoto({ section: e.section as Section, left: Date.now() - lastTouch.current < 10_000 ? -1 : 3 });
      },
      [toast],
    ),
  );
  useEffect(() => {
    if (!goto || goto.left < 0) return;
    if (goto.left === 0) {
      open(goto.section);
      setGoto(null);
      return;
    }
    const t = setTimeout(() => setGoto((g) => (g && g.left > 0 ? { ...g, left: g.left - 1 } : g)), 1000);
    return () => clearTimeout(t);
  }, [goto]); // eslint-disable-line react-hooks/exhaustive-deps
  const { inv } = useInventory();
  const waiting = useMemo(() => (inv?.sessions ?? []).filter((s) => s.agent && s.kind !== "terminal" && stateOf(s).key === "wait").length, [inv]);

  const [side, setSide] = useNavSide();
  const talk = useTalk();
  const where = `la sezione ${SECTIONS.find((x) => x.id === section)?.label ?? section} della Plancia`;
  // dentro gli Agenti lo dice la Board, che sa anche il progetto aperto
  useEffect(() => void (section !== "agents" && talkScreen(where)), [where, section]);
  // Parla chiede una sezione (con l'agente in evidenza o una pagina dei Tasti)
  useEffect(() => {
    const apply = () => {
      if (!wanted) return;
      const w = wanted;
      wanted = null;
      open(w.section, w.agent ? { agent: w.agent } : undefined);
      // «fammi vedere i miei agenti»: la panoramica di tutti, anche se eri dentro un progetto
      if (w.section === "agents" && !w.agent) setShow((v) => ({ agent: null, n: (v?.n ?? 0) + 1 }));
      if (w.page) showDeckPage(w.page);
    };
    apply();
    window.addEventListener("cell:desk", apply);
    return () => window.removeEventListener("cell:desk", apply);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // il foro della fotocamera e la barra dei gesti, in orizzontale, stanno di lato: desk.css ne tiene conto
  const i = cell.insets();
  const pad = { "--il": `${i.left}px`, "--ir": `${i.right}px` } as CSSProperties;

  return (
    <div className="desk" data-nav={side} style={pad} role="dialog" aria-label="Plancia" onPointerDown={() => (lastTouch.current = Date.now())}>
      <NavBar side={side} onSide={setSide}>
        {SECTIONS.map((s) => (
          <button key={s.id} className={`dk-tab${section === s.id ? " on" : ""}`} onClick={() => open(s.id)} aria-current={section === s.id ? "page" : undefined}>
            <span className="dk-tab-icon">
              <Icon name={s.icon} size={22} />
              {s.id === "agents" && waiting > 0 && (
                <i className="dk-badge" aria-label={`${waiting} ti aspettano`}>
                  {waiting}
                </i>
              )}
            </span>
            <span className="dk-tab-label">{s.label}</span>
          </button>
        ))}
        {/* Parla: la conversazione a voce con il Mac (Talk.tsx); il microfono resta aperto finché non la chiudi */}
        <button className={`dk-tab dk-talk${talk.on ? " on" : ""}`} onClick={() => (talk.on ? stopTalk() : startTalk(where))} aria-pressed={talk.on}>
          <span className="dk-tab-icon">
            <Icon name="mic" size={22} />
          </span>
          <span className="dk-tab-label">Parla</span>
        </button>
        {/* sull'iPad (con la tastiera resta sempre in orizzontale) da qui si va alle schermate: sessioni, file, agenda… */}
        {isTablet && (
          <button className="dk-tab dk-tab-out" onClick={() => setPlanciaClosed(true)}>
            <span className="dk-tab-icon">
              <Icon name="layers" size={22} />
            </span>
            <span className="dk-tab-label">Sessioni</span>
          </button>
        )}
      </NavBar>
      {/* prima delle sezioni e sempre montato: i livelli della Board (progetto, vista divisa) si registrano dopo,
          restano sopra e Indietro chiude prima quelli */}
      <BackToHome section={section} onBack={() => open("home")} />
      <main className="dk-main">
        <ClipOffer />
        {goto && (
          <div className="dk-goto" role="status">
            {goto.left > 0 ? `Vado a ${SECTIONS.find((x) => x.id === goto.section)?.label} tra ${goto.left}…` : `Il Mac propone ${SECTIONS.find((x) => x.id === goto.section)?.label}`}
            <button className="chip" onClick={() => setGoto(null)}>
              Resta
            </button>
            <button
              className="chip on"
              onClick={() => {
                open(goto.section);
                setGoto(null);
              }}
            >
              Vai ora
            </button>
          </div>
        )}
        {boardOn && (
          <div className="dk-section dk-agents" hidden={section !== "agents"}>
            <BoardView go={go} embedded hidden={section !== "agents"} show={show} />
          </div>
        )}
        {section === "home" && (
          <Pane k="home">
            <SheetOut.Provider value>
              <Home open={open} waiting={waiting} />
            </SheetOut.Provider>
          </Pane>
        )}
        {section === "deck" && (
          <Pane k="deck">
            <DeckView open={open} />
          </Pane>
        )}
        {section === "music" && (
          <Pane k="music">
            <MusicView />
          </Pane>
        )}
        {section === "today" && (
          <Pane k="today">
            <TodayView />
          </Pane>
        )}
      </main>
      <TalkPanel />
    </div>
  );
}

/**
 * Indietro da una sezione: torna alla Home. Si rimette in cima alla pila a ogni cambio di sezione, prima dei livelli
 * della sezione nuova. Non va rimontato (con una key): in sviluppo StrictMode rifà gli effetti dei componenti nuovi
 * dopo tutti gli altri, e finirebbe sopra al progetto aperto.
 */
function BackToHome({ section, onBack }: { section: Section; onBack: () => void }) {
  useBackLayer(onBack, section !== "home", section);
  return null;
}

function Pane({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div key={k} className={`dk-section dk-pane-${k}`}>
      {children}
    </div>
  );
}
