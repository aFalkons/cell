// Vocale dalla vista orizzontale (Board.tsx): un microfono accanto a ogni card agente.
// Tocchi il microfono e parli; tocchi di nuovo e il Mac trascrive (whisper.cpp, /api/transcribe); il testo
// compare in grande e Invia lo manda all'agente. Non c'è nessun campo di testo: la tastiera non si apre mai.
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { cell } from "../bridge";
import { hub, type Session } from "../hub";
import { Icon } from "../icons";
import { useBackLayer, useToast } from "../ui";
import "../styles/voice.css";

/** Poi si ferma da sola e trascrive: un microfono dimenticato acceso non registra per ore. */
const MAX_SECONDS = 180;

type Phase =
  | { k: "rec"; start: number }
  | { k: "transcribing" }
  | { k: "ready" }
  | { k: "sending" };

const micError = (r: string) =>
  r === "permission" ? "Consenti il microfono e tocca di nuovo" : r;
const errText = (e: unknown) =>
  e instanceof TypeError
    ? "Mac non raggiungibile"
    : e instanceof Error
      ? e.message
      : String(e);
const clock = (s: number) =>
  `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Il bottone accanto alla card. Il pannello si apre solo se il microfono parte davvero. */
export function VoiceButton({ s, mark }: { s: Session; mark: ReactNode }) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const start = async () => {
    const r = await cell.startRecording();
    if (r === "ok") setOpen(true);
    else toast(micError(r), true);
  };
  return (
    <>
      <button
        className="vc-mic"
        onClick={start}
        aria-label={`Messaggio vocale a ${s.title || "questo agente"}`}
      >
        <Icon name="mic" size={22} />
      </button>
      {open &&
        createPortal(
          <VoiceSheet s={s} mark={mark} onClose={() => setOpen(false)} />,
          document.body,
        )}
    </>
  );
}

/**
 * Il pannello sopra le card: registra, trascrive, fa rileggere e invia. Si chiude con ✕ o Indietro (mai toccando
 * fuori, per non perdere un vocale con un tocco sbagliato); chiudendo, il microfono si spegne.
 */
function VoiceSheet({
  s,
  mark,
  onClose,
}: {
  s: Session;
  mark: ReactNode;
  onClose: () => void;
}) {
  const toast = useToast();
  const [phase, setPhase] = useState<Phase>({ k: "rec", start: Date.now() });
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [level, setLevel] = useState(0);
  const [now, setNow] = useState(Date.now());
  const live = useRef(phase);
  live.current = phase;

  // Il registratore del telefono è uno solo (lo usano anche composer e diario): chiudendo il pannello si
  // spegne solo se la registrazione in corso l'abbiamo avviata noi. Il pannello si apre già registrando.
  const mine = useRef(true);
  useBackLayer(onClose);
  useEffect(
    () => () => {
      if (mine.current) cell.cancelRecording();
    },
    [],
  );

  const stop = async () => {
    if (live.current.k !== "rec") return;
    live.current = { k: "transcribing" };
    mine.current = false;
    const wav = cell.stopRecording();
    if (!wav) {
      setPhase({ k: "ready" });
      return;
    }
    setPhase({ k: "transcribing" });
    try {
      const t = (await hub.transcribe(wav)).text.trim();
      if (t) setText((prev) => (prev ? `${prev} ${t}` : t));
      else
        setError(
          "Non ho sentito niente: riprova un po' più vicino al telefono",
        );
    } catch (e) {
      setError(errText(e));
    }
    setPhase({ k: "ready" });
  };

  useEffect(() => {
    if (phase.k !== "rec") return;
    const t = setInterval(() => {
      setLevel(cell.recordingLevel());
      setNow(Date.now());
      if (Date.now() - phase.start > MAX_SECONDS * 1000) void stop();
    }, 100);
    return () => clearInterval(t);
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Registra ancora: keep = aggiunge al testo che c'è, altrimenti lo butta e ricomincia. */
  const again = async (keep: boolean) => {
    setError("");
    const r = await cell.startRecording();
    if (r !== "ok") return setError(micError(r));
    mine.current = true;
    if (!keep) setText("");
    setPhase({ k: "rec", start: Date.now() });
  };

  const send = async (mode: "send" | "queue") => {
    const t = text.trim();
    if (!t || phase.k === "sending") return;
    setError("");
    setPhase({ k: "sending" });
    try {
      await hub.send(s.id, t, mode);
      toast(
        mode === "queue"
          ? "Messo in coda: parte quando finisce il turno"
          : `Inviato a ${s.title || "l'agente"}`,
      );
      onClose();
    } catch (e) {
      setError(errText(e));
      setPhase({ k: "ready" });
    }
  };

  const busy = s.indicator === "working" || s.indicator === "background";
  const secs =
    phase.k === "rec" ? Math.max(0, Math.floor((now - phase.start) / 1000)) : 0;
  const status =
    phase.k === "rec"
      ? text
        ? "Aggiungi: parla, poi tocca il bottone rosso"
        : "Parla, poi tocca il bottone rosso"
      : phase.k === "transcribing"
        ? "Trascrivo sul Mac…"
        : phase.k === "sending"
          ? "Invio…"
          : text
            ? "Rileggi e invia"
            : "Niente da inviare";
  const i = cell.insets();
  const pad = {
    paddingLeft: Math.max(16, i.left),
    paddingRight: Math.max(16, i.right),
  } as CSSProperties;

  return (
    <div className="vc-backdrop" style={pad}>
      <div
        className={`vc-panel is-${phase.k}`}
        role="dialog"
        aria-label={`Messaggio vocale a ${s.title || "l'agente"}`}
      >
        <div className="vc-head">
          {mark}
          <div className="vc-who">
            <b>{s.title || "Sessione senza titolo"}</b>
            <span>{status}</span>
          </div>
          <button
            className="vc-close"
            onClick={onClose}
            aria-label="Annulla il vocale"
          >
            <Icon name="close" size={20} />
          </button>
        </div>

        {phase.k === "rec" && (
          <div className="vc-rec">
            {text && <p className="vc-text vc-before">{text}</p>}
            <button
              className="vc-stop"
              onClick={() => void stop()}
              style={{ "--lv": level } as CSSProperties}
              aria-label="Fine: trascrivi"
            >
              <span className="vc-square" />
            </button>
            <div className="vc-time">
              <span className="rec-dot" />
              {clock(secs)}
            </div>
          </div>
        )}

        {phase.k === "transcribing" && (
          <div className="vc-wait">
            <i className="vc-spin" />
            Trascrivo sul Mac…
          </div>
        )}

        {(phase.k === "ready" || phase.k === "sending") && (
          <>
            <div className="vc-body">
              {text ? (
                <p className="vc-text">{text}</p>
              ) : (
                <p className="vc-empty">{error || "Non ho sentito niente"}</p>
              )}
            </div>
            {error && text && <div className="vc-error">{error}</div>}
            <div className="vc-actions">
              <button
                className="btn"
                onClick={() => again(false)}
                disabled={phase.k === "sending"}
              >
                <Icon name="refresh" size={18} />
                Rifai
              </button>
              {text && (
                <button
                  className="btn"
                  onClick={() => again(true)}
                  disabled={phase.k === "sending"}
                >
                  <Icon name="mic" size={18} />
                  Aggiungi
                </button>
              )}
              <span className="vc-gap" />
              {text && busy && (
                <button
                  className="btn"
                  onClick={() => void send("queue")}
                  disabled={phase.k === "sending"}
                >
                  Dopo il turno
                </button>
              )}
              {text && (
                <button
                  className="btn primary vc-send"
                  onClick={() => void send("send")}
                  disabled={phase.k === "sending"}
                >
                  <Icon name="send" size={18} />
                  {phase.k === "sending" ? "Invio…" : "Invia"}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
