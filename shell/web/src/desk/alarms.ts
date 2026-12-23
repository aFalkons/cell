// Allarmi dei widget a tempo (timer, pomodoro): suonano e vibrano allo scadere, qualunque sezione della Plancia
// tu stia guardando. Il suono si fa con Web Audio (niente file): il browser lo permette solo dopo un tocco, quindi
// chi fa partire un timer chiama unlockSound() nel tocco stesso, e se la pagina si è ricaricata con un timer in corso
// basta il primo tocco qualsiasi. iOS inoltre ferma l'audio quando esci dall'app ("interrupted"): si riprende prima
// di suonare. Un allarme scaduto mentre la pagina era chiusa o nascosta si vede appena torni.
import { useEffect, useRef } from "react";
import { useToast } from "../ui";
import { isWidget, useDeck } from "./deckApi";

let ctx: AudioContext | null = null;

/** Da chiamare dentro un tocco: prepara l'audio, così allo scadere può suonare anche senza un tocco nuovo. */
export function unlockSound() {
  try {
    if (!ctx || ctx.state === "closed") ctx = new AudioContext();
    // su iOS lo stato può essere anche "interrupted" (uscito dall'app, telefonata), che i tipi non conoscono
    if (ctx.state !== "running") void ctx.resume().catch(() => {});
  } catch {
    /* niente audio: resta la vibrazione */
  }
}

/** Tre doppi bip, come una sveglia gentile. */
function beeps(c: AudioContext) {
  const t0 = c.currentTime + 0.05;
  for (let i = 0; i < 6; i++) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = "sine";
    o.frequency.value = i % 2 ? 1320 : 880;
    const at = t0 + Math.floor(i / 2) * 0.6 + (i % 2) * 0.18;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
    o.connect(g).connect(c.destination);
    o.start(at);
    o.stop(at + 0.17);
  }
}

export function ring() {
  navigator.vibrate?.([300, 150, 300, 150, 300]);
  const c = ctx;
  if (!c) return;
  if (c.state === "running") return beeps(c);
  // fermo: si prova a riprenderlo; se il browser ci mette troppo è meglio il silenzio di un suono in ritardo
  const asked = Date.now();
  void c.resume().then(
    () => Date.now() - asked < 5000 && beeps(c),
    () => {},
  );
}

// gli allarmi già dati: anche dopo una ricarica della pagina non si ripete quello di un'ora fa
const SEEN = "cell.alarms.seen";
const fired = new Set<string>();
try {
  for (const k of JSON.parse(localStorage.getItem(SEEN) ?? "[]") as string[]) fired.add(k);
} catch {
  /* senza memoria: al più si rivede un avviso */
}
function markFired(key: string) {
  fired.add(key);
  try {
    localStorage.setItem(SEEN, JSON.stringify([...fired].slice(-30)));
  } catch {
    /* vedi sopra */
  }
}

const LABEL: Record<string, string> = { timer: "Timer finito", pomodoro: "Pomodoro: fine della fase" };
/** quante volte suona se non lo fermi, e ogni quanto */
const TIMES = 3;
const EVERY = 6000;
/** più vecchi di così non si annunciano: il widget dice comunque "Fatto" */
const OLD = 12 * 3600_000;

const late = (ms: number) => (ms < 60_000 ? "" : ms < 3600_000 ? ` · ${Math.round(ms / 60_000)} min fa` : ` · ${Math.round(ms / 3600_000)} h fa`);

/** Programma un allarme per ogni widget a tempo che sta girando (montato una volta, nella Plancia). */
export function useAlarms() {
  const { deck } = useDeck();
  const toast = useToast();
  const running = useRef(false);
  const again = useRef<ReturnType<typeof setTimeout>[]>([]);
  const missed = useRef<(() => void)[]>([]);
  const quiet = () => {
    again.current.forEach(clearTimeout);
    again.current = [];
  };

  useEffect(() => {
    if (!deck) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    running.current = false;
    for (const page of deck.pages)
      for (const it of page.items) {
        if (!isWidget(it) || !(it.widget in LABEL)) continue;
        const endAt = Number(it.options?.endAt ?? 0);
        const key = `${it.id}:${endAt}`;
        if (!endAt || fired.has(key) || Date.now() - endAt > OLD) continue;
        if (endAt > Date.now()) running.current = true;
        // già scaduto (la pagina era chiusa) o in scadenza: con la pagina nascosta il timer del browser può arrivare
        // in ritardo, e il messaggio dice da quanto
        timers.push(
          setTimeout(
            () => {
              if (fired.has(key)) return;
              markFired(key);
              quiet();
              ring();
              for (let n = 1; n < TIMES; n++) again.current.push(setTimeout(ring, n * EVERY));
              const label = typeof it.options?.label === "string" && it.options.label ? `: ${it.options.label}` : "";
              const say = () => toast(`⏰ ${LABEL[it.widget]}${label}${late(Date.now() - endAt)}`);
              // a pagina nascosta il messaggio sparirebbe prima che tu torni: lo si tiene per il ritorno
              if (document.visibilityState === "visible") say();
              else missed.current.push(say);
            },
            Math.max(0, endAt - Date.now()),
          ),
        );
      }
    return () => timers.forEach(clearTimeout);
  }, [deck, toast]);

  useEffect(() => {
    // un tocco qualsiasi zittisce l'allarme e, se un timer gira, tiene pronto l'audio (pagina ricaricata, iOS tornato
    // dall'altra app); click e non pointerdown: su iOS solo il tocco finito vale come permesso di suonare
    const tap = () => {
      quiet();
      if (running.current) unlockSound();
    };
    const back = () => {
      if (document.visibilityState !== "visible") return;
      if (running.current && ctx) unlockSound();
      missed.current.splice(0).forEach((say) => say());
    };
    document.addEventListener("click", tap, true);
    document.addEventListener("visibilitychange", back);
    return () => {
      document.removeEventListener("click", tap, true);
      document.removeEventListener("visibilitychange", back);
      quiet();
    };
  }, []);
}
