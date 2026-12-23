// Parla: il tasto nella barra della Plancia e il pannello della conversazione a voce (il canale è in talkChannel.ts).
// Il pannello è piccolo: sulla Plancia sta in basso, sopra la barra; sulle altre schermate (la chat di un agente, le
// impostazioni…) galleggia appena sopra il campo della chat, così vedi Parla che ci scrive e la testata resta libera. La Plancia o la schermata restano visibili dietro:
// quando dici «fammi vedere gli agenti» vedi la pagina cambiare mentre lui risponde.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { draftSent, draftUnsent } from "../chat/draft";
import { Icon } from "../icons";
import { Talk, type NavTo, type Phase } from "./talkChannel";
import "../styles/talk.css";

type State = { on: boolean; phase: Phase; you: string; youFinal: boolean; reply: string; error: string | null };
let state: State = { on: false, phase: "starting", you: "", youFinal: false, reply: "", error: null };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => {
  state = { ...state, ...p };
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
export const useTalk = () => useSyncExternalStore(subscribe, () => state);

let talk: Talk | null = null;
let navigate: (to: NavTo) => void = () => {};
let screenNow = "Plancia";

/** Chi sa cambiare schermata (App.tsx): Parla gli chiede di andare dove dici. */
export const setTalkNav = (f: (to: NavTo) => void) => void (navigate = f);
/** Cosa c'è sullo schermo, in parole: il Mac lo usa per capire «questo», «qui». */
export function talkScreen(text: string) {
  if (text === screenNow) return;
  screenNow = text;
  talk?.screen(text);
}

/** Apre la conversazione. Va chiamata dentro il tocco: il microfono e l'audio di iOS partono solo così. */
export function startTalk(screen = screenNow) {
  screenNow = screen;
  if (talk) return;
  set({ on: true, phase: "starting", you: "", youFinal: false, reply: "", error: null });
  const t = new Talk({
    phase: (phase) => set({ phase }),
    heard: (you, youFinal) => set(state.youFinal && !youFinal ? { you, youFinal, reply: "" } : { you, youFinal }),
    say: (text) => set({ reply: state.reply ? `${state.reply} ${text}` : text }),
    nav: (to) => navigate(to),
    sent: (id, ok) => (ok ? draftSent(id) : draftUnsent(id)),
    ready: () => {},
    error: (error) => set({ error }),
    closed: (reason) => {
      talk = null;
      set({ on: false, error: reason });
    },
  });
  talk = t;
  void t.start().then((r) => {
    if (r === "ok") t.screen(screenNow);
    else {
      if (talk === t) talk = null;
      set({ on: false, error: r });
    }
  });
}

export function stopTalk() {
  talk?.close();
  talk = null;
  set({ on: false, error: null });
}

const LABEL: Record<Phase, string> = { starting: "Mi preparo…", listening: "Ti ascolto", thinking: "Ci penso…", speaking: "Parlo" };

/**
 * Il pannello: il cerchio (si muove con la tua voce quando ascolta, gira quando pensa, pulsa quando parla), quello
 * che ha capito e quello che risponde. Uno solo alla volta: dentro la Plancia, o sopra le altre schermate (`floating`).
 */
export function TalkPanel({ floating = false }: { floating?: boolean }) {
  const s = useTalk();
  const orb = useRef<HTMLDivElement>(null);

  // il livello del microfono va dritto nello stile: niente render a ogni fotogramma
  useEffect(() => {
    if (!s.on) return;
    let raf = 0;
    const loop = () => {
      orb.current?.style.setProperty("--lvl", String(talk?.level ?? 0));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [s.on]);

  // Safari spegne il microfono quando la pagina non si vede: la conversazione si chiude, si riapre con un tocco
  useEffect(() => {
    if (!s.on) return;
    const hide = () => document.visibilityState === "hidden" && stopTalk();
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [s.on]);

  if (!s.on && !s.error) return null;
  const busy = s.phase === "thinking" || s.phase === "speaking";
  return (
    <div className={`tk ${s.on ? `tk-${s.phase}` : "tk-off"}${floating ? " tk-float" : ""}`} role="status" aria-live="polite">
      <div className="tk-orb" ref={orb} aria-hidden>
        <i />
      </div>
      <div className="tk-body">
        <div className="tk-label">{s.on ? LABEL[s.phase] : "Conversazione chiusa"}</div>
        {s.error && <div className="tk-error">{s.error}</div>}
        {s.you && <div className={`tk-you${busy ? " dim" : ""}`}>{s.you}</div>}
        {busy && s.reply && <div className="tk-reply">{s.reply}</div>}
        {s.on && !s.you && s.phase === "listening" && <div className="tk-hint">Parla pure: quando ti fermi, rispondo.</div>}
      </div>
      <div className="tk-actions">
        {s.on && busy && (
          <button className="tk-btn" onClick={() => talk?.interrupt()} aria-label="Interrompi">
            <Icon name="stop" size={18} />
          </button>
        )}
        <button className="tk-btn" onClick={() => (s.on ? stopTalk() : set({ error: null }))} aria-label={s.on ? "Chiudi la conversazione" : "Chiudi"}>
          <Icon name="close" size={18} />
        </button>
      </div>
    </div>
  );
}
