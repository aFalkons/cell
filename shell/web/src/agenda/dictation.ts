// Dettatura per il diario: come quella della chat (chat/Composer.tsx). Si registra sul telefono, si trascrive sul Mac
// (whisper.cpp), il testo arriva a chi chiama. Nel browser registra webRecorder.ts (solo in https: canRecord).
import { useEffect, useRef, useState } from "react";
import { canRecord, cell } from "../bridge";
import { hub } from "../hub";
import { openVoiceHelp, voiceMissing } from "../VoiceHelp";

export type Dictation = {
  state: "idle" | "recording" | "transcribing";
  secs: number;
  level: number;
  toggle: () => Promise<void>;
  cancel: () => void;
};

export function useDictation(onText: (t: string) => void, onError: (m: string) => void): Dictation {
  const [state, setState] = useState<Dictation["state"]>("idle");
  const [start, setStart] = useState(0);
  const [level, setLevel] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (state !== "recording") return;
    const t = setInterval(() => {
      setLevel(cell.recordingLevel());
      tick((n) => n + 1);
    }, 100);
    return () => clearInterval(t);
  }, [state]);
  // uscendo dal diario non si lascia il microfono acceso (solo se la registrazione è nostra)
  const mine = useRef(false);
  useEffect(() => () => void (mine.current && cell.cancelRecording()), []);

  const toggle = async () => {
    if (state === "transcribing") return;
    if (!canRecord) return openVoiceHelp();
    if (state === "idle") {
      const r = await cell.startRecording();
      if (r === "ok") {
        mine.current = true;
        setStart(Date.now());
        setState("recording");
      } else onError(r === "permission" ? "Consenti il microfono e tocca di nuovo" : r);
      return;
    }
    const wav = cell.stopRecording();
    mine.current = false;
    if (!wav) return setState("idle");
    setState("transcribing");
    try {
      const { text } = await hub.transcribe(wav);
      if (text) onText(text);
      else onError("Non ho sentito niente");
    } catch (e) {
      if (voiceMissing(e)) openVoiceHelp();
      else onError(e instanceof TypeError ? "Per trascrivere serve il Mac" : (e as Error).message);
    }
    setState("idle");
  };
  const cancel = () => {
    cell.cancelRecording();
    mine.current = false;
    setState("idle");
  };
  return { state, secs: state === "recording" ? Math.floor((Date.now() - start) / 1000) : 0, level, toggle, cancel };
}
