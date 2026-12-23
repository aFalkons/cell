// Registrazione dal browser (iPad, Mac): la stessa cosa che fa Recorder.java sul telefono, cioè un WAV mono a
// 16 kHz in PCM16, in base64, che l'hub trascrive con whisper.cpp senza conversioni. Il microfono il browser lo dà
// solo in un contesto sicuro: https (hub/tls.ts) o localhost.
//
// ScriptProcessor e non AudioWorklet: niente modulo da caricare, e su Safari e Chrome funziona ancora ovunque.
// I campioni si tengono a piena frequenza e si ricampionano solo alla fine.

const RATE = 16_000;

let ctx: AudioContext | null = null;
let stream: MediaStream | null = null;
let src: MediaStreamAudioSourceNode | null = null;
let proc: ScriptProcessorNode | null = null;
let chunks: Float32Array[] = [];
let level = 0;

/** C'è un microfono raggiungibile dalla pagina (https o localhost, e il browser lo prevede). */
export const webRecordingAvailable = (): boolean => typeof window !== "undefined" && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;

function cleanup() {
  try {
    proc?.disconnect();
    src?.disconnect();
  } catch {
    /* già staccati */
  }
  stream?.getTracks().forEach((t) => t.stop());
  void ctx?.close().catch(() => {});
  ctx = null;
  stream = null;
  src = null;
  proc = null;
  level = 0;
}

/** "ok", "permission" (l'utente ha negato il microfono) o il messaggio d'errore. Va chiamata dentro un tocco. */
export async function startWebRecording(): Promise<string> {
  if (!webRecordingAvailable()) return "Per registrare da qui serve la pagina in https";
  if (ctx) return "ok";
  // l'AudioContext nasce subito, dentro il tocco: iOS lo lascerebbe sospeso se nascesse dopo un await
  const c = new AudioContext();
  ctx = c;
  chunks = [];
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (ctx !== c) {
      // annullata mentre il browser chiedeva il permesso
      s.getTracks().forEach((t) => t.stop());
      return "annullata";
    }
    stream = s;
    await c.resume();
    src = c.createMediaStreamSource(s);
    proc = c.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(d));
      let sum = 0;
      for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      level = Math.min(1, Math.sqrt(sum / d.length) * 4);
    };
    src.connect(proc);
    proc.connect(c.destination); // senza un'uscita alcuni browser non chiamano onaudioprocess (esce silenzio)
    return "ok";
  } catch (e) {
    cleanup();
    const name = (e as DOMException)?.name;
    if (name === "NotAllowedError" || name === "SecurityError") return "permission";
    if (name === "NotFoundError") return "Nessun microfono trovato";
    return (e as Error)?.message || "Il microfono non parte";
  }
}

/** Ferma e restituisce il WAV in base64 ("" se non c'era niente). */
export function stopWebRecording(): string {
  const rate = ctx?.sampleRate ?? 48_000;
  const parts = chunks;
  chunks = [];
  cleanup();
  const total = parts.reduce((n, p) => n + p.length, 0);
  if (total < rate / 4) return ""; // meno di un quarto di secondo: un tocco per sbaglio
  const all = new Float32Array(total);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return toBase64(wav16k(all, rate));
}

export function cancelWebRecording() {
  chunks = [];
  cleanup();
}

export const webRecordingLevel = () => level;

/** Ricampiona a 16 kHz (media sui campioni di ogni passo: fa anche da filtro) e scrive un WAV PCM16 mono. */
export function wav16k(input: Float32Array, rate: number): Uint8Array {
  const step = rate / RATE;
  const n = Math.floor(input.length / step);
  const out = new Uint8Array(44 + n * 2);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true); // lunghezza del blocco fmt
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true); // byte al secondo
  v.setUint16(32, 2, true); // byte per campione
  v.setUint16(34, 16, true); // bit
  text(36, "data");
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * step);
    const b = Math.max(a + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = a; j < b && j < input.length; j++) sum += input[j];
    const x = Math.max(-1, Math.min(1, sum / (b - a)));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
