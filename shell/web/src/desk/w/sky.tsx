// Widget del cielo, per la città scelta nel meteo: previsioni (ore o giorni), sole e luna, qualità dell'aria.
// Tutto da Open-Meteo, chiesto dal telefono solo se il widget c'è; l'ultima risposta resta per quando manca la rete.
import { useState } from "react";
import { Icon } from "../../icons";
import { dayNow, hourNow, placeTime, useForecast, usePlace, usePublicJson } from "../glance";
import { opt, type WidgetProps } from "../widgets";
import { Old, PubWait } from "./pub";
import { CityPrompt, Days, Hours, WeatherSheet } from "./weather";

/** Una riga: ore o giorni, un tocco cambia. Alto due righe: tutte e due, e un tocco apre il foglio del meteo. */
export function ForecastWidget(p: WidgetProps) {
  const { place, data, at, error, loading, retry } = useForecast();
  const [open, setOpen] = useState(false);
  if (!place) return <CityPrompt />;
  if (!data || hourNow(data, p.now) < 0) return <PubWait what="Previsioni" error={error} loading={loading} retry={retry} />;
  const both = p.item.h >= 2;
  const days = opt(p, "mode", p.item.w >= 3 ? "days" : "hours") === "days";
  const n = Math.max(4, p.item.w * 2 + 1);
  return (
    <>
      <button
        className={`dk-card ws-fore${both ? " both" : ""}`}
        onClick={() => (both ? setOpen(true) : p.setOptions({ mode: days ? "hours" : "days" }))}
        aria-label={both ? "Apri il meteo" : days ? "Mostra le prossime ore" : "Mostra i prossimi giorni"}
      >
        {(both || !days) && <Hours f={data} at={at} now={p.now} n={n} />}
        {(both || days) && <Days f={data} now={p.now} n={Math.min(7, n)} />}
        <Old at={at} error={error} />
      </button>
      {open && <WeatherSheet onClose={() => setOpen(false)} />}
    </>
  );
}

/** Fase della luna (0 = nuova, 0.5 = piena) dal ciclo sinodico medio: basta per un widget. */
export function moonPhase(t = Date.now()): number {
  const known = Date.UTC(2000, 0, 6, 18, 14); // una luna nuova nota
  const synodic = 29.530588853 * 86_400_000;
  return ((((t - known) % synodic) + synodic) % synodic) / synodic;
}
const MOON = ["Luna nuova", "Luna crescente", "Primo quarto", "Gibbosa crescente", "Luna piena", "Gibbosa calante", "Ultimo quarto", "Luna calante"];

/** La parte illuminata: mezzo bordo della luna, chiuso dal confine dell'ombra (mezza ellisse). Al sud è specchiata. */
function Moon({ phase, south }: { phase: number; south: boolean }) {
  const c = Math.cos(2 * Math.PI * phase); // 1 nuova, 0 quarti, −1 piena
  const waxing = phase <= 0.5;
  const back = c > 0 === waxing ? 0 : 1; // falce: il confine torna dallo stesso lato del bordo; gibbosa: dall'altro
  return (
    <svg viewBox="0 0 40 40" className="ws-moon" style={south ? { transform: "scaleX(-1)" } : undefined} aria-hidden>
      <circle cx="20" cy="20" r="16" className="ws-moon-dark" />
      <path d={`M20 4A16 16 0 0 ${waxing ? 1 : 0} 20 36A${(16 * Math.abs(c)).toFixed(2)} 16 0 0 ${back} 20 4Z`} className="ws-moon-lit" />
    </svg>
  );
}

const inTime = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

export function SunMoonWidget(p: WidgetProps) {
  const { place, data, at, error, loading, retry } = useForecast();
  const ph = moonPhase(p.now);
  const moon = (
    <span className="ws-sun-moon">
      <Moon phase={ph} south={(place?.lat ?? 0) < 0} />
      <span className="ws-sun-text">
        <b>{MOON[Math.round(ph * 8) % 8]}</b>
        <small>{Math.round(((1 - Math.cos(2 * Math.PI * ph)) / 2) * 100)}%<i> illuminata</i></small>
      </span>
    </span>
  );
  const d = data?.daily;
  const i = data ? dayNow(data, p.now) : -1;
  // la luna non ha bisogno della rete: si vede sempre, e al posto del sole si dice cosa manca
  if (!place || !data || !d || i < 0)
    return place ? (
      <button className="dk-card ws-sun" onClick={retry} aria-label="Riprova a leggere alba e tramonto">
        <span className="ws-sun-times ws-sun-no">
          <small>{error && !loading ? `Alba e tramonto: ${error}. Tocca per riprovare` : "Alba e tramonto…"}</small>
        </span>
        {moon}
      </button>
    ) : (
      <CityPrompt className="dk-card ws-sun">
        <span className="ws-sun-times ws-sun-no">
          <small>Tocca e scegli la città per alba e tramonto</small>
        </span>
        {moon}
      </CityPrompt>
    );
  const rise = placeTime(d.sunrise[i], data);
  const set = placeTime(d.sunset[i], data);
  const next = d.sunrise[i + 1]; // dopo il tramonto conta l'alba di domani
  const light = p.now < rise ? `alba tra ${inTime(rise - p.now)}` : p.now < set ? `buio tra ${inTime(set - p.now)}` : next ? `alba tra ${inTime(placeTime(next, data) - p.now)}` : "sole tramontato";
  return (
    <div className="dk-card ws-sun">
      <span className="ws-sun-times">
        <span>
          <Icon name="sun" size={16} /> {(p.now >= set && next ? next : d.sunrise[i]).slice(11, 16)}
        </span>
        <span>
          <Icon name="moon" size={16} /> {d.sunset[i].slice(11, 16)}
        </span>
        <small>{light}</small>
      </span>
      {moon}
      <Old at={at} error={error} />
    </div>
  );
}

type Air = { current?: { european_aqi: number | null; pm2_5: number | null; pm10: number | null; ozone: number | null; nitrogen_dioxide: number | null } };
const AQI: [number, string, string][] = [
  [20, "Buona", "good"],
  [40, "Discreta", "fair"],
  [60, "Moderata", "mod"],
  [80, "Scarsa", "poor"],
  [100, "Molto scarsa", "bad"],
  [Infinity, "Pessima", "bad"],
];
const n0 = (v: number | null) => (v == null ? "–" : Math.round(v));

export function AirWidget(p: WidgetProps) {
  const place = usePlace();
  const { data, at, error, loading, retry } = usePublicJson<Air>(place ? `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${place.lat}&longitude=${place.lon}&current=european_aqi,pm2_5,pm10,ozone,nitrogen_dioxide` : null, 60 * 60_000);
  if (!place) return <CityPrompt />;
  const c = data?.current;
  if (c?.european_aqi == null) return <PubWait what="Aria" error={error ?? (data ? "qui non è misurata" : null)} loading={loading} retry={retry} />;
  const aqi = c.european_aqi;
  const [, word, tone] = AQI.find(([lim]) => aqi <= lim)!;
  return (
    <div className={`dk-card ws-air aq-${tone}`}>
      <span className="ws-air-main">
        <b>{Math.round(aqi)}</b>
        <span>
          <small>Aria · {place.name}</small>
          <em>{word}</em>
        </span>
      </span>
      {/* la scala europea: 0 buona, 100 e oltre pessima */}
      <i className="ws-air-scale" aria-hidden>
        <i style={{ left: `${Math.min(100, Math.max(0, aqi))}%` }} />
      </i>
      {p.item.w >= 2 && (
        <small className="ws-air-detail">
          PM2,5 {n0(c.pm2_5)} · PM10 {n0(c.pm10)} · O₃ {n0(c.ozone)} · NO₂ {n0(c.nitrogen_dioxide)}
        </small>
      )}
      <Old at={at} error={error} />
    </div>
  );
}
