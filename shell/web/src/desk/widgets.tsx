// I widget della griglia dei Tasti: riquadri più grandi di un tasto che mostrano qualcosa del Mac o della giornata.
// Ognuno dice in quali misure sta (celle della griglia 6 × 3) e si adatta alla misura scelta (container query in
// desk.css). Si aggiungono in "Modifica" toccando uno spazio vuoto.
import type { ReactNode } from "react";
import { Icon, type IconName } from "../icons";
import { SheetOut, useToast } from "../ui";
import { audio, useAudio } from "./audio";
import { AgentsCard } from "./AgentsCard";
import type { OpenSection } from "./Desk";
import { ClockBlock, MacBlock, QuotaBlock, TodayCard, WeatherBlock } from "./Home";
import { MusicCard, MusicView, VolumeRow } from "./Music";
import type { WidgetItem } from "./deckApi";
import { MORE_WIDGETS } from "./widgets-more";
import { AnalogWidget, CountdownWidget, PomodoroWidget, ProgressWidget, StopwatchWidget, TimerWidget, WorldClockWidget } from "./w/time";
import { BreatheWidget, ChecklistWidget, CounterWidget, NoteWidget, QuoteWidget } from "./w/personal";
import { AirWidget, ForecastWidget, SunMoonWidget } from "./w/sky";
import { WeatherWidget } from "./w/weather";
import { ClipWidget, DictateWidget } from "./clip";
import { AppsWidget, BrightnessWidget, ChartWidget, CommandWidget, DiskWidget, GaugeWidget, LyricsWidget, OnAirWidget, ProcsWidget } from "./w/mac";

export type Opts = Record<string, string | number | boolean>;
export type WidgetProps = {
  item: WidgetItem;
  /** la pagina del widget (gli id sono unici solo dentro la pagina) */
  pageId: string;
  now: number;
  open: OpenSection;
  /** salva opzioni o stato del widget (timer partito, spunte, testo della nota…) nella configurazione sul Mac */
  setOptions: (patch: Opts) => void;
};
/** Un'opzione che si cambia toccando il widget in Modifica. */
export type OptionDef =
  | { key: string; label: string; type: "text" | "textarea"; placeholder?: string; hint?: string }
  | { key: string; label: string; type: "number"; min?: number; max?: number; hint?: string }
  | { key: string; label: string; type: "select"; choices: [string, string][] }
  | { key: string; label: string; type: "bool" };
export type WidgetDef = {
  type: string;
  name: string;
  icon: IconName;
  desc: string;
  /** misure possibili [larghezza, altezza] in celle, dalla più piccola */
  sizes: [number, number][];
  /** gruppo nella galleria */
  group?: string;
  options?: OptionDef[];
  /** valori iniziali delle opzioni quando lo aggiungi */
  defaults?: Opts;
  render: (p: WidgetProps) => ReactNode;
};
/** Un'opzione del widget, o il suo valore iniziale. */
export function opt(p: { item: WidgetItem }, key: string, fallback: string): string;
export function opt(p: { item: WidgetItem }, key: string, fallback: number): number;
export function opt(p: { item: WidgetItem }, key: string, fallback: boolean): boolean;
export function opt(p: { item: WidgetItem }, key: string, fallback: string | number | boolean) {
  const v = p.item.options?.[key];
  return typeof v === typeof fallback ? v : fallback;
}

/** Volume del Mac, muto e microfono in un riquadro solo; con più microfoni, si sceglie quale usare. */
function VolumeWidget() {
  const { volume: v } = useAudio();
  const toast = useToast();
  if (!v) return <div className="dk-card wd-wait">Chiedo al Mac il volume…</div>;
  const act = (patch: Parameters<typeof audio.volume>[0]) => void audio.volume(patch).catch((e) => toast((e as Error).message, true));
  return (
    <div className="dk-card wd-volume">
      <VolumeRow v={v} />
      {/* il microfono, da dove esce l'audio e, se sono più d'uno, quale microfono: se non ci stanno si scorrono */}
      <div className="wd-mics">
        <button className={`chip mu-mic${v.inputMuted ? " off" : ""}`} onClick={() => act({ inputMuted: !v.inputMuted })}>
          <Icon name={v.inputMuted ? "micOff" : "mic"} size={14} />
          {v.inputMuted ? "Microfono spento" : "Microfono acceso"}
        </button>
        {v.devices.length > 1 &&
          v.devices.map((d) => (
            <button key={`o:${d.name}`} className={`chip${d.current ? " on" : ""}`} aria-pressed={d.current} aria-label={`Uscita audio: ${d.name}`} onClick={() => !d.current && act({ device: d.name })}>
              <Icon name="volume" size={14} />
              <span>{d.name}</span>
            </button>
          ))}
        {(v.inputs?.length ?? 0) > 1 &&
          v.inputs!.map((d) => (
            <button key={`i:${d.name}`} className={`chip${d.current ? " on" : ""}`} aria-pressed={d.current} aria-label={`Microfono: ${d.name}`} onClick={() => !d.current && act({ inputDevice: d.name })}>
              <Icon name="mic" size={14} />
              <span>{d.name.replace(/^Microfono (di )?/, "")}</span>
            </button>
          ))}
      </div>
    </div>
  );
}

export const WIDGETS: WidgetDef[] = [
  // ---- Mac e agenti
  { group: "Mac", type: "music", name: "Musica", icon: "music", desc: "Cosa suona sul Mac, con comandi e volume", sizes: [[2, 1], [3, 1], [2, 2], [3, 2], [4, 2], [6, 3]], render: ({ item, open }) => (item.w >= 4 && item.h >= 3 ? <MusicView /> : <MusicCard onOpen={() => open("music")} />) },
  { group: "Mac", type: "volume", name: "Volume", icon: "volume", desc: "Volume del Mac, muto, uscita audio e microfono", sizes: [[2, 1], [3, 1]], render: () => <VolumeWidget /> },
  { group: "Mac", type: "mac", name: "Stato del Mac", icon: "cpu", desc: "CPU, memoria, batteria, rete", sizes: [[2, 1], [3, 1], [2, 2]], render: () => <MacBlock /> },
  { group: "Mac", type: "chart", name: "Grafico", icon: "cpu", desc: "CPU, memoria o rete negli ultimi minuti; un tocco passa alla prossima", sizes: [[2, 1], [3, 1], [3, 2], [6, 1], [6, 2]], options: [{ key: "metric", label: "Cosa", type: "select", choices: [["cpu", "CPU"], ["mem", "Memoria"], ["rx", "Download"], ["tx", "Upload"]] }], defaults: { metric: "cpu" }, render: (p) => <ChartWidget {...p} /> },
  { group: "Mac", type: "gauge", name: "Anello", icon: "cpu", desc: "CPU, memoria, disco o batteria in grande; un tocco passa al prossimo", sizes: [[1, 1], [2, 2]], options: [{ key: "metric", label: "Cosa", type: "select", choices: [["cpu", "CPU"], ["mem", "Memoria"], ["disk", "Disco"], ["battery", "Batteria"]] }], defaults: { metric: "cpu" }, render: (p) => <GaugeWidget {...p} /> },
  { group: "Mac", type: "disk", name: "Disco e memoria", icon: "folder", desc: "Quanto spazio è usato e quanto ne resta", sizes: [[2, 1], [3, 1], [2, 2]], render: () => <DiskWidget /> },
  { group: "Mac", type: "procs", name: "Processi", icon: "terminal", desc: "I più pesanti; i tuoi si chiudono con due tocchi", sizes: [[2, 2], [3, 2], [2, 3], [3, 3]], options: [{ key: "by", label: "Ordina per", type: "select", choices: [["cpu", "CPU"], ["mem", "Memoria"]] }], defaults: { by: "cpu" }, render: (p) => <ProcsWidget {...p} /> },
  { group: "Mac", type: "command", name: "Comando", icon: "terminal", desc: "L'output di un comando, rifatto da solo; un tocco lo rilancia", sizes: [[1, 1], [2, 1], [2, 2], [3, 1], [3, 2], [6, 2]], options: [{ key: "title", label: "Titolo", type: "text", placeholder: "Spazio libero" }, { key: "command", label: "Comando (zsh)", type: "textarea", hint: "Un output corto (fino a 14 caratteri) diventa un numero grande" }, { key: "cwd", label: "Cartella", type: "text", placeholder: "~/code/progetto" }, { key: "interval", label: "Ogni quanti secondi", type: "number", min: 5, max: 86400 }], defaults: { interval: 30 }, render: (p) => <CommandWidget {...p} /> },
  { group: "Mac", type: "apps", name: "Tutte le app", icon: "apps", desc: "Le app del Mac: un tocco le apre", sizes: [[2, 2], [3, 2], [3, 3], [6, 2], [6, 3]], options: [{ key: "only", label: "Solo queste (nomi separati da virgola)", type: "text", placeholder: "vuoto = tutte" }], render: (p) => <AppsWidget {...p} /> },
  { group: "Mac", type: "onair", name: "In onda", icon: "mic", desc: "Si accende quando microfono o videocamera del Mac sono in uso", sizes: [[1, 1], [2, 1], [3, 1]], options: [{ key: "text", label: "Scritta", type: "text", placeholder: "IN ONDA" }], render: (p) => <OnAirWidget {...p} /> },
  { group: "Mac", type: "brightness", name: "Luminosità", icon: "sun", desc: "Luminosità dello schermo del Mac", sizes: [[2, 1], [3, 1]], render: () => <BrightnessWidget /> },
  { group: "Mac", type: "clip", name: "Appunti", icon: "copy", desc: "Appunti condivisi col Mac, nei due sensi", sizes: [[2, 1], [3, 1], [2, 2], [3, 2]], render: () => <ClipWidget /> },
  { group: "Mac", type: "dictate", name: "Dettatura", icon: "mic", desc: "Parli, il Mac trascrive, il testo va negli appunti del Mac", sizes: [[1, 1], [2, 1], [3, 1]], render: (p) => <DictateWidget {...p} /> },
  { group: "Mac", type: "lyrics", name: "Testi", icon: "music", desc: "Il testo della canzone che suona: scorre da solo, un tocco su una riga ci va", sizes: [[2, 1], [3, 1], [3, 2], [4, 2], [6, 2]], render: () => <LyricsWidget /> },
  { group: "Agenti", type: "quota", name: "Quote di Claude", icon: "agent", desc: "Limite delle 5 ore e della settimana, con il ritmo", sizes: [[2, 1], [3, 1], [2, 2]], render: ({ now }) => <QuotaBlock now={now} /> },
  { group: "Agenti", type: "agents", name: "Agenti", icon: "agent", desc: "Tutti gli agenti e cosa stanno facendo: si scorre, un tocco ne apre uno", sizes: [[2, 2], [3, 2], [2, 3], [3, 3]], render: ({ now, open }) => <AgentsCard now={now} onOpen={() => open("agents")} onAgent={(agent) => open("agents", { agent })} /> },
  { group: "Agenti", type: "today", name: "Oggi", icon: "calendar", desc: "Agenda e cose da fare di oggi", sizes: [[2, 2], [3, 2], [2, 3], [3, 3]], render: ({ open }) => <TodayCard onOpen={() => open("today")} /> },
  // ---- tempo
  { group: "Tempo", type: "clock", name: "Orologio", icon: "history", desc: "Ora e data, grandi", sizes: [[1, 1], [2, 1], [3, 1], [2, 2]], render: ({ now }) => <ClockBlock now={now} /> },
  { group: "Tempo", type: "analog", name: "Orologio analogico", icon: "history", desc: "Con le lancette", sizes: [[1, 1], [2, 2]], options: [{ key: "seconds", label: "Lancetta dei secondi", type: "bool" }], defaults: { seconds: true }, render: (p) => <AnalogWidget {...p} /> },
  { group: "Tempo", type: "world", name: "Fusi orari", icon: "globe", desc: "L'ora in altre città", sizes: [[2, 1], [3, 1], [2, 2]], options: [{ key: "zones", label: "Città (separate da virgola)", type: "text", placeholder: "Londra, New York, Tokyo", hint: "Fino a 6 città: Londra, Dubai, San Francisco… o nomi IANA come Asia/Tokyo" }], render: (p) => <WorldClockWidget {...p} /> },
  { group: "Tempo", type: "timer", name: "Timer", icon: "history", desc: "Conto alla rovescia con allarme; mentre gira si allunga", sizes: [[1, 1], [2, 1], [2, 2]], options: [{ key: "label", label: "Nome", type: "text", placeholder: "Pasta, bucato…" }, { key: "minutes", label: "Minuti", type: "number", min: 1, max: 600 }], defaults: { minutes: 5 }, render: (p) => <TimerWidget {...p} /> },
  { group: "Tempo", type: "pomodoro", name: "Pomodoro", icon: "zap", desc: "25 minuti di lavoro, poi pausa; conta quelli di oggi e si può saltare una fase", sizes: [[1, 1], [2, 1], [2, 2]], options: [{ key: "work", label: "Minuti di lavoro", type: "number", min: 1, max: 120 }, { key: "short", label: "Pausa breve", type: "number", min: 1, max: 60 }, { key: "long", label: "Pausa lunga (ogni 4)", type: "number", min: 1, max: 90 }], defaults: { work: 25, short: 5, long: 15 }, render: (p) => <PomodoroWidget {...p} /> },
  { group: "Tempo", type: "stopwatch", name: "Cronometro", icon: "history", desc: "Avvia, ferma, azzera; nel 2 × 1 anche i giri", sizes: [[1, 1], [2, 1]], render: (p) => <StopwatchWidget {...p} /> },
  { group: "Tempo", type: "countdown", name: "Quanto manca", icon: "calendar", desc: "Giorni che mancano a una data; un tocco la cambia", sizes: [[1, 1], [2, 1]], options: [{ key: "title", label: "A cosa", type: "text", placeholder: "Vacanze" }, { key: "date", label: "Data", type: "text", placeholder: "25/12", hint: "25/12 (la prossima volta che arriva), 25/12/2027 o 2027-12-25. Si cambia anche toccando il widget" }], render: (p) => <CountdownWidget {...p} /> },
  { group: "Tempo", type: "progress", name: "Avanzamento", icon: "refresh", desc: "Quanto è passato di giorno, settimana, mese, anno", sizes: [[2, 1], [3, 1], [2, 2]], render: (p) => <ProgressWidget {...p} /> },
  // ---- cielo
  { group: "Cielo", type: "weather", name: "Meteo", icon: "cloudSun", desc: "Adesso e le prossime ore; un tocco apre la settimana", sizes: [[1, 1], [2, 1], [2, 2]], render: ({ item, now }) => (item.w === 1 ? <WeatherBlock /> : <WeatherWidget now={now} />) },
  { group: "Cielo", type: "forecast", name: "Previsioni", icon: "cloudRain", desc: "Le prossime ore o i prossimi giorni: un tocco cambia", sizes: [[2, 1], [3, 1], [4, 1], [6, 1], [3, 2]], options: [{ key: "mode", label: "Mostra", type: "select", choices: [["hours", "Le prossime ore"], ["days", "I prossimi giorni"]] }], render: (p) => <ForecastWidget {...p} /> },
  { group: "Cielo", type: "sunmoon", name: "Sole e luna", icon: "moon", desc: "Alba, tramonto, luce rimasta, fase della luna", sizes: [[2, 1], [3, 1]], render: (p) => <SunMoonWidget {...p} /> },
  { group: "Cielo", type: "air", name: "Qualità dell'aria", icon: "cloudFog", desc: "Indice europeo, PM2,5 e PM10", sizes: [[1, 1], [2, 1]], render: (p) => <AirWidget {...p} /> },
  // ---- personali
  { group: "Personale", type: "note", name: "Nota", icon: "note", desc: "Un appunto da scrivere o dettare", sizes: [[2, 1], [2, 2], [3, 2], [3, 3]], render: (p) => <NoteWidget {...p} /> },
  { group: "Personale", type: "checklist", name: "Checklist", icon: "checkSquare", desc: "Voci da spuntare, ogni giorno da capo se vuoi; tenendone premuta una la cambi", sizes: [[2, 2], [2, 3], [3, 2], [3, 3]], options: [{ key: "title", label: "Titolo", type: "text", placeholder: "Routine" }, { key: "lines", label: "Voci (una per riga)", type: "textarea" }, { key: "daily", label: "Si azzera ogni giorno", type: "bool" }], defaults: { title: "Routine", daily: true }, render: (p) => <ChecklistWidget {...p} /> },
  { group: "Personale", type: "counter", name: "Contatore", icon: "plus", desc: "Un numero da aumentare e diminuire, o da scrivere toccandolo", sizes: [[1, 1], [2, 1]], options: [{ key: "label", label: "Cosa conti", type: "text", placeholder: "Caffè" }, { key: "step", label: "Passo", type: "number", min: 1, max: 1000 }], defaults: { label: "Contatore", step: 1, value: 0 }, render: (p) => <CounterWidget {...p} /> },
  { group: "Personale", type: "breathe", name: "Respiro", icon: "spark", desc: "Respirazione guidata", sizes: [[1, 1], [2, 2]], options: [{ key: "pattern", label: "Ritmo", type: "select", choices: [["box", "4-4-4-4 (box)"], ["478", "4-7-8"], ["calm", "5-5 calmo"]] }], defaults: { pattern: "box" }, render: (p) => <BreatheWidget {...p} /> },
  { group: "Personale", type: "quote", name: "Citazione", icon: "quote", desc: "Una frase al giorno; un tocco ne mostra un'altra", sizes: [[2, 1], [3, 1]], render: (p) => <QuoteWidget {...p} /> },
];

// i widget nuovi stanno in widgets-more.tsx (vedi lì perché)
WIDGETS.push(...MORE_WIDGETS);

export const widgetDef = (type: string) => WIDGETS.find((w) => w.type === type);

/** Un widget sulla griglia; se il tipo non esiste più (app vecchia) lo dice invece di sparire. */
/** Motivi di sfondo dei widget (desk-more.css): si scelgono toccando il widget in Modifica. */
export const PATTERNS: [string, string][] = [
  ["", "Nessuno"],
  ["dots", "Puntini"],
  ["grid", "Griglia"],
  ["stripes", "Righe"],
  ["waves", "Onde"],
  ["glow", "Alone"],
];

export function WidgetBox(p: WidgetProps) {
  const def = widgetDef(p.item.widget);
  const pattern = typeof p.item.options?.pattern === "string" ? p.item.options.pattern : "";
  // colore e motivo valgono per tutto il riquadro: la tinta diventa anche l'accento (anelli, barre, numeri)
  const style = p.item.color ? ({ "--wc": p.item.color } as React.CSSProperties) : undefined;
  return (
    <div className={`wd-host wd-${p.item.widget} wd-${p.item.w}x${p.item.h}${p.item.color ? " tint" : ""}${pattern ? ` styled pat-${pattern}` : ""}`} style={style}>
      {def ? (
        <SheetOut.Provider value>{def.render(p)}</SheetOut.Provider>
      ) : (
        <div className="dk-card wd-wait">
          <Icon name="grid" size={18} />
          Widget "{p.item.widget}": aggiorna l'app
        </div>
      )}
    </div>
  );
}
