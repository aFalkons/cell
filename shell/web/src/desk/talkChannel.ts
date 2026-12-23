// Parla: il canale della conversazione a voce con il Mac (hub/voice.ts).
// Il microfono resta aperto per tutta la conversazione e va al Mac a pacchetti da 40 ms (PCM 16 bit, 16 kHz) su un
// WebSocket; dal Mac tornano lo stato (ascolto, penso, parlo), quello che ha capito, le frasi della risposta e la loro
// voce (PCM 24 kHz), che qui si mette in fila e si suona. Un solo AudioContext per registrare e suonare: su iPad due
// contesti si contendono la sessione audio.

export type Phase = "starting" | "listening" | "thinking" | "speaking";
/** Dove portare lo schermo: una sezione della Plancia (con l'agente o la pagina dei Tasti) o una schermata dell'app;
 *  `type`: il testo da scrivere nella chat che si apre (lo manda poi l'hub, o lo lascia lì: sent / unsent). */
export type NavTo =
  | { plancia: "home" | "agents" | "deck" | "music" | "today"; agent?: string | null; page?: string | null }
  | { view: { name: string; [k: string]: string }; type?: string };

export type TalkHandlers = {
  phase(p: Phase): void;
  heard(text: string, final: boolean): void;
  say(text: string): void;
  nav(to: NavTo): void;
  sent(sessionId: string, ok: boolean): void;
  ready(model: string): void;
  error(message: string): void;
  closed(reason: string): void;
};

const RATE = 16_000;
const PACKET = 640; // 40 ms a 16 kHz

export class Talk {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private ws: WebSocket | null = null;
  private proc: ScriptProcessorNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private mute: GainNode | null = null;
  private wake: { release(): Promise<void> } | null = null;
  private pending = new Int16Array(PACKET);
  private filled = 0;
  private pos = 0; // posizione frazionaria nel ricampionamento
  private playAt = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private endOf = new Map<number, number>(); // id della frase → quando finisce di suonare (tempo dell'AudioContext)
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private closedByUs = false;
  /** livello del microfono, 0–1, per il cerchio */
  level = 0;

  constructor(private on: TalkHandlers) {}

  /** Va chiamata dentro un tocco: iOS lascia sospeso un AudioContext nato dopo un await. Restituisce "ok" o l'errore. */
  async start(): Promise<string> {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return "Per parlare serve la pagina in https";
    const c = new AudioContext();
    this.ctx = c;
    // registrare e suonare insieme, una volta sola per tutta la conversazione (Safari 17+)
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = "play-and-record";
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (this.ctx !== c) {
        s.getTracks().forEach((t) => t.stop());
        return "annullata";
      }
      this.stream = s;
      await c.resume();
    } catch (e) {
      this.cleanup();
      const name = (e as DOMException)?.name;
      if (name === "NotAllowedError" || name === "SecurityError") return "Consenti il microfono per parlare";
      if (name === "NotFoundError") return "Nessun microfono trovato";
      return (e as Error)?.message || "Il microfono non parte";
    }
    this.connect();
    this.capture();
    // lo schermo resta acceso finché parli: a schermo spento Safari chiude il microfono
    try {
      this.wake = await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen") ?? null;
    } catch {
      /* non disponibile: pazienza */
    }
    return "ok";
  }

  /** Dove sei nell'app, perché il Mac sappia cosa stai guardando. */
  screen(text: string) {
    this.sendJson({ t: "screen", screen: text });
  }

  /** Smetti di parlare: il Mac butta il resto della risposta e torna ad ascoltare. */
  interrupt() {
    this.flush();
    this.sendJson({ t: "interrupt" });
  }

  close() {
    this.closedByUs = true;
    this.ws?.close(1000, "fine");
    this.cleanup();
  }

  private sendJson(m: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/voice`);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onmessage = (e) => (typeof e.data === "string" ? this.message(JSON.parse(e.data)) : this.audio(e.data as ArrayBuffer));
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.cleanup();
      if (!this.closedByUs) this.on.closed(e.reason || "Il Mac ha chiuso la conversazione");
    };
  }

  private message(m: { t: string; phase?: Phase; text?: string; final?: boolean; section?: string; agent?: string | null; to?: NavTo; model?: string; error?: string; id?: number | string }) {
    switch (m.t) {
      case "ready":
        this.on.ready(m.model ?? "");
        break;
      case "state":
        if (m.phase) this.on.phase(m.phase);
        break;
      case "heard":
        this.on.heard(m.text ?? "", !!m.final);
        break;
      case "say":
        this.on.say(m.text ?? "");
        break;
      case "nav":
        if (m.to) this.on.nav(m.to);
        // un hub di prima manda solo la sezione
        else if (m.section) this.on.nav({ plancia: m.section as "home", agent: m.agent ?? null });
        break;
      case "sent":
      case "unsent":
        if (typeof m.id === "string") this.on.sent(m.id, m.t === "sent");
        break;
      case "said":
        if (typeof m.id === "number") this.played(m.id);
        break;
      case "stop":
        this.flush();
        break;
      case "error":
        this.on.error(m.error ?? "errore");
        break;
    }
  }

  /** La voce di una frase: 4 byte con il numero della frase, poi PCM 16 bit mono a 24 kHz. */
  private audio(buf: ArrayBuffer) {
    const c = this.ctx;
    if (!c || buf.byteLength <= 4) return;
    const id = new DataView(buf).getUint32(0, true);
    const pcm = new Int16Array(buf, 4, (buf.byteLength - 4) >> 1);
    const b = c.createBuffer(1, pcm.length, 24_000);
    const ch = b.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(c.destination);
    // un piccolo margine all'inizio: i pacchetti arrivano a scatti
    const at = Math.max(c.currentTime + 0.04, this.playAt);
    s.start(at);
    this.playAt = at + b.duration;
    this.endOf.set(id, this.playAt);
    this.sources.add(s);
    s.onended = () => this.sources.delete(s);
  }

  /** La frase è arrivata tutta: quando finisce di suonare lo si dice al Mac, che poi torna ad ascoltare. */
  private played(id: number) {
    const c = this.ctx;
    const end = this.endOf.get(id);
    this.endOf.delete(id);
    const wait = c && end ? Math.max(0, (end - c.currentTime) * 1000) : 0;
    const t = setTimeout(() => {
      this.timers.delete(t);
      this.sendJson({ t: "played", id });
    }, wait);
    this.timers.add(t);
  }

  private flush() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* già finita */
      }
    }
    this.sources.clear();
    this.endOf.clear();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.playAt = 0;
  }

  private capture() {
    const c = this.ctx!;
    this.src = c.createMediaStreamSource(this.stream!);
    // ScriptProcessor e non AudioWorklet, come webRecorder.ts: funziona ovunque senza moduli da caricare
    this.proc = c.createScriptProcessor(2048, 1, 1);
    const step = c.sampleRate / RATE;
    this.proc.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      this.level = Math.min(1, Math.sqrt(sum / d.length) * 5);
      // ricampiona a 16 kHz (media sui campioni di ogni passo) e manda pacchetti da 40 ms
      while (this.pos + step <= d.length) {
        const a = Math.floor(this.pos);
        const b = Math.min(d.length, Math.floor(this.pos + step));
        let acc = 0;
        for (let i = a; i < b; i++) acc += d[i];
        const v = Math.max(-1, Math.min(1, acc / Math.max(1, b - a)));
        this.pending[this.filled++] = v < 0 ? v * 32768 : v * 32767;
        if (this.filled === PACKET) {
          if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(this.pending.slice().buffer);
          this.filled = 0;
        }
        this.pos += step;
      }
      this.pos -= d.length;
    };
    this.mute = c.createGain();
    this.mute.gain.value = 0;
    this.src.connect(this.proc);
    // senza un'uscita alcuni browser non chiamano onaudioprocess; il guadagno a zero non fa sentire il microfono
    this.proc.connect(this.mute);
    this.mute.connect(c.destination);
  }

  private cleanup() {
    this.flush();
    try {
      this.proc?.disconnect();
      this.src?.disconnect();
      this.mute?.disconnect();
    } catch {
      /* già staccati */
    }
    if (this.proc) this.proc.onaudioprocess = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => {});
    void this.wake?.release().catch(() => {});
    this.ctx = null;
    this.stream = null;
    this.proc = null;
    this.src = null;
    this.mute = null;
    this.wake = null;
    this.level = 0;
  }
}
