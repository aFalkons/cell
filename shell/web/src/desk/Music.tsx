// Musica e volume del Mac nella Plancia: quello che suona in qualunque app
// (YouTube Music, Lyra, il browser…) tramite media-control, il volume, il muto, il microfono e l'uscita audio.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Icon } from "../icons";
import { useToast } from "../ui";
import { artUrl, audio, clock, elapsedNow, useAudio, useTicker, type Media, type Volume } from "./audio";

const errText = (e: unknown) => (e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message);

/** Esegue un comando audio e, se fallisce, lo dice. */
function useAct() {
  const toast = useToast();
  return (p: Promise<unknown>) => p.catch((e) => toast(errText(e), true));
}

function Art({ m, className }: { m: Media | null; className: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  const ok = m?.artId && broken !== m.artId;
  return (
    <span className={`${className}${ok ? "" : " empty"}`}>
      {ok ? <img src={artUrl(m!.artId!)} alt="" onError={() => setBroken(m!.artId)} /> : <Icon name="music" size={34} />}
    </span>
  );
}

/** La barra del brano: si trascina per spostarsi (se l'app lo permette). */
function Scrub({ m, big = false }: { m: Media; big?: boolean }) {
  useTicker(m.playing);
  const act = useAct();
  const [drag, setDrag] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const pos = drag ?? elapsedNow(m) ?? 0;
  const dur = m.duration ?? 0;
  const pct = dur ? Math.min(100, (pos / dur) * 100) : 0;
  const at = (x: number) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (x - r.left) / r.width)) * dur;
  };
  const can = m.canSeek && dur > 0;
  return (
    <div className={`mu-scrub${big ? " big" : ""}${can ? " can" : ""}`}>
      <div
        ref={bar}
        className="mu-bar"
        style={{ "--p": `${pct}%` } as CSSProperties}
        onPointerDown={(e) => {
          if (!can) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag(at(e.clientX));
        }}
        onPointerMove={(e) => drag != null && setDrag(at(e.clientX))}
        onPointerUp={() => {
          if (drag == null) return;
          const to = drag;
          setDrag(null);
          void act(audio.command("seek", to));
        }}
        onPointerCancel={() => setDrag(null)}
        role="slider"
        aria-label="Posizione nel brano"
        aria-valuemin={0}
        aria-valuemax={Math.round(dur)}
        aria-valuenow={Math.round(pos)}
      >
        <i />
      </div>
      <span className="mu-times">
        <span>{clock(pos)}</span>
        <span>{dur ? clock(dur) : ""}</span>
      </span>
    </div>
  );
}

function Transport({ m, big = false }: { m: Media; big?: boolean }) {
  const act = useAct();
  const size = big ? 30 : 22;
  return (
    <div className={`mu-transport${big ? " big" : ""}`}>
      <button className="mu-btn" disabled={!m.canSkip} onClick={() => void act(audio.command("previous"))} aria-label="Brano precedente">
        <Icon name="prev" size={size} className="fill" />
      </button>
      <button className="mu-btn play" onClick={() => void act(audio.command("toggle"))} aria-label={m.playing ? "Pausa" : "Play"}>
        <Icon name={m.playing ? "pause" : "play"} size={big ? 34 : 24} className="fill" />
      </button>
      <button className="mu-btn" disabled={!m.canSkip} onClick={() => void act(audio.command("next"))} aria-label="Brano successivo">
        <Icon name="next" size={size} className="fill" />
      </button>
    </div>
  );
}

/** Il volume del Mac: icona = muto sì/no, cursore che manda il valore mentre lo trascini (al massimo 8 volte al secondo). */
export function VolumeRow({ v }: { v: Volume }) {
  const act = useAct();
  const [local, setLocal] = useState<number | null>(null);
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const value = local ?? v.output ?? 0; // mai undefined: il cursore resta "controllato" anche senza dati
  const push = (n: number, final = false) => {
    clearTimeout(timer.current);
    const go = () => {
      last.current = Date.now();
      void act(audio.volume({ output: n, ...(v.muted && n > 0 ? { muted: false } : {}) })).finally(() => final && setLocal(null));
    };
    if (final || Date.now() - last.current > 125) go();
    else timer.current = setTimeout(go, 125);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div className={`mu-volume${v.muted ? " muted" : ""}`}>
      <button className="mu-mute" onClick={() => void act(audio.volume({ muted: !v.muted }))} aria-label={v.muted ? "Riattiva l'audio" : "Muto"}>
        <Icon name={v.muted || value === 0 ? "volumeOff" : "volume"} size={20} />
      </button>
      <input
        type="range"
        min={0}
        max={100}
        value={value}
        style={{ "--p": `${value}%` } as CSSProperties}
        onChange={(e) => {
          const n = Number(e.target.value);
          setLocal(n);
          push(n);
        }}
        onPointerUp={(e) => push(Number((e.target as HTMLInputElement).value), true)}
        onKeyUp={(e) => push(Number((e.target as HTMLInputElement).value), true)}
        aria-label="Volume del Mac"
      />
      <span className="mu-vol-n">{v.muted ? "muto" : value}</span>
    </div>
  );
}

const NO_TOOL = "Sul Mac manca media-control (brew install media-control)";

export function MusicView() {
  const { media: m, volume: v, online } = useAudio();
  const act = useAct();
  const playing = !!m?.title;
  return (
    <div className="mu-view">
      {m?.artId && <img className="mu-glow" src={artUrl(m.artId)} alt="" aria-hidden />}
      <Art m={playing ? m : null} className="mu-art" />
      <div className="mu-side">
        {!m ? (
          <div className="mu-empty">{online ? "Chiedo al Mac cosa suona…" : "Collego al Mac…"}</div>
        ) : !m.available ? (
          <div className="mu-empty">{m.error ?? NO_TOOL}</div>
        ) : !playing ? (
          <div className="mu-empty">
            <b>Niente in riproduzione</b>
            <span>Fai partire la musica sul Mac (YouTube Music, Lyra, il browser…) e la vedi qui.</span>
          </div>
        ) : (
          <>
            <span className="mu-app">{m.app ?? "Mac"}</span>
            <b className="mu-title">{m.title}</b>
            <span className="mu-artist">{[m.artist, m.album].filter(Boolean).join(" · ")}</span>
            <Scrub m={m} big />
            <Transport m={m} big />
          </>
        )}
        {v && (
          <div className="mu-bottom">
            <VolumeRow v={v} />
            <div className="mu-outputs">
              {v.devices.length > 1 &&
                v.devices.map((d) => (
                  <button key={d.name} className={`chip${d.current ? " on" : ""}`} onClick={() => !d.current && void act(audio.volume({ device: d.name }))}>
                    <Icon name={/cuffi|headphone|airpods|buds/i.test(d.name) ? "headphones" : "volume"} size={14} />
                    {d.name}
                  </button>
                ))}
              {v.devices.length === 1 && (
                <span className="mu-device">
                  <Icon name="volume" size={14} />
                  {v.devices[0].name}
                </span>
              )}
              <button className={`chip mu-mic${v.inputMuted ? " off" : ""}`} onClick={() => void act(audio.volume({ inputMuted: !v.inputMuted }))}>
                <Icon name={v.inputMuted ? "micOff" : "mic"} size={14} />
                {v.inputMuted ? "Microfono spento" : "Microfono acceso"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** In Home: la musica in piccolo. Copertina e titolo aprono la sezione Musica; sotto, barra, comandi e volume. */
export function MusicCard({ onOpen }: { onOpen: () => void }) {
  const { media: m, volume: v } = useAudio();
  const playing = !!m?.title;
  return (
    <div className="dk-card mu-card">
      {m?.artId && playing && <img className="mu-glow" src={artUrl(m.artId)} alt="" aria-hidden />}
      <button className="mu-card-open" onClick={onOpen} aria-label="Apri Musica">
        <Art m={playing ? m : null} className="mu-art small" />
        <span className="mu-card-text">
          {playing ? (
            <>
              <span className="mu-app">{m!.app ?? "Mac"}</span>
              <b className="mu-title">{m!.title}</b>
              <span className="mu-artist">{m!.artist ?? ""}</span>
            </>
          ) : (
            <>
              <span className="mu-app">Musica</span>
              <b className="mu-title muted">{m && !m.available ? NO_TOOL : "Niente in riproduzione"}</b>
            </>
          )}
        </span>
      </button>
      {playing && <Scrub m={m!} />}
      <div className="mu-card-controls">
        {playing && <Transport m={m!} />}
        {v && <VolumeRow v={v} />}
      </div>
    </div>
  );
}
