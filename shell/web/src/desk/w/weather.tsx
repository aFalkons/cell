// Il meteo della città scelta: il widget (da 2×1 in su), le righe di ore e giorni che usano anche le previsioni, e il
// foglio con tutta la settimana che si apre toccando il meteo, anche dalla Home. La città si cambia toccandone il nome.
import { useState, type ReactNode } from "react";
import { Icon } from "../../icons";
import { PromptSheet, Sheet, useToast } from "../../ui";
import { choosePlace, dayNow, hourNow, sky, useWeather, weatherNow, type Forecast } from "../glance";
import { Old, PubWait } from "./pub";

/** Il foglio che chiede la città: vale per tutti i widget del cielo. */
export function useCityPrompt(initial = "") {
  const [asking, setAsking] = useState(false);
  const toast = useToast();
  const sheet = asking && (
    <PromptSheet
      title="Città del meteo"
      initial={initial}
      confirm="Usa questa"
      onClose={() => setAsking(false)}
      onSubmit={(name) =>
        void choosePlace(name).then(
          (pl) => toast(`Meteo di ${pl.name}`),
          (e) => toast(e instanceof TypeError ? "Senza rete: riprova" : (e as Error).message, true),
        )
      }
    />
  );
  return { ask: () => setAsking(true), sheet };
}

/** Senza città il widget non ha niente da mostrare: un tocco e la si sceglie qui (vale per tutti i widget del cielo). */
export function CityPrompt({ children, className = "dk-card wd-wait pb-wait" }: { children?: ReactNode; className?: string }) {
  const { ask, sheet } = useCityPrompt();
  return (
    <>
      <button className={className} onClick={ask} aria-label="Scegli la città del meteo">
        {children ?? (
          <>
            <Icon name="cloudSun" size={20} />
            <small>Tocca e scegli la città</small>
          </>
        )}
      </button>
      {sheet}
    </>
  );
}

/** La pioggia si scrive dal 30% in su; se non piove mai la riga non c'è proprio. */
const wet = (v: number | null | undefined) => v != null && v >= 30;
const rain = (v: number | null | undefined) => (wet(v) ? `${v}%` : "\u00a0");

/** Le prossime `n` ore, da quella in corso (che dice lo stesso grado del numero grande). `at`: di quando è la risposta. */
export function Hours({ f, at, now, n }: { f: Forecast; at: number; now: number; n: number }) {
  const h = f.hourly;
  const start = hourNow(f, now);
  if (!h || start < 0) return null;
  const cur = weatherNow(f, at, now);
  const rainy = h.precipitation_probability.slice(start, start + n).some(wet);
  return (
    <span className="ws-cells">
      {h.time.slice(start, start + n).map((t, i) => {
        const j = start + i;
        const x = i === 0 && cur ? cur : { temp: h.temperature_2m[j], code: h.weather_code[j], day: h.is_day[j] === 1 };
        return (
          <span key={t} className="ws-cell">
            <small>{i === 0 ? "Ora" : t.slice(11, 13)}</small>
            <Icon name={sky(x.code, x.day).icon} size={22} />
            <b>{Math.round(x.temp)}°</b>
            {rainy && <small className="ws-rain">{rain(h.precipitation_probability[j])}</small>}
          </span>
        );
      })}
    </span>
  );
}

/** I prossimi `n` giorni, da oggi: massima, minima e pioggia. */
export function Days({ f, now, n }: { f: Forecast; now: number; n: number }) {
  const d = f.daily;
  const start = dayNow(f, now);
  if (!d || start < 0) return null;
  const rainy = d.precipitation_probability_max.slice(start, start + n).some(wet);
  const today = new Date(now + f.utc_offset_seconds * 1000).toISOString().slice(0, 10);
  return (
    <span className="ws-cells">
      {d.time.slice(start, start + n).map((t, i) => {
        const j = start + i;
        return (
          <span key={t} className="ws-cell">
            <small>{t === today ? "Oggi" : new Date(`${t}T12:00`).toLocaleDateString("it-IT", { weekday: "short" })}</small>
            <Icon name={sky(d.weather_code[j]).icon} size={22} />
            <b>{Math.round(d.temperature_2m_max[j])}°</b>
            <small className="ws-min">{Math.round(d.temperature_2m_min[j])}°</small>
            {rainy && <small className="ws-rain">{rain(d.precipitation_probability_max[j])}</small>}
          </span>
        );
      })}
    </span>
  );
}

/** Tutto il meteo in un foglio: adesso, le prossime 24 ore che scorrono, la settimana. */
export function WeatherSheet({ onClose }: { onClose: () => void }) {
  const { place, weather: w, forecast: f, at, error, retry, loading } = useWeather();
  const city = useCityPrompt(place?.name);
  const now = Date.now();
  const s = w ? sky(w.code, w.day) : null;
  const d = f ? dayNow(f, now) : -1;
  return (
    <>
      <Sheet title="Meteo" onClose={onClose}>
        <div className="ww-sheet">
          <div className="ww-sheet-head">
            <Icon name={s?.icon ?? "cloud"} size={44} className="gl-sky" />
            <b>{w ? `${Math.round(w.temp)}°` : "–°"}</b>
            <span>
              {s?.text ?? error ?? "…"}
              <small>
                {f?.current && now - at < 3_600_000 ? `percepiti ${Math.round(f.current.apparent_temperature)}°` : ""}
                {f?.daily && d >= 0 ? ` · sole ${f.daily.sunrise[d].slice(11, 16)}–${f.daily.sunset[d].slice(11, 16)}` : ""}
              </small>
            </span>
            <button className="chip ww-change" onClick={city.ask} aria-label={`${place?.name}: cambia città`}>
              {place?.name ?? "Scegli la città"}
              <Icon name="pencil" size={13} />
            </button>
          </div>
          {f ? (
            <>
              <div className="sheet-label">Prossime ore</div>
              <div className="ww-hours">
                <Hours f={f} at={at} now={now} n={24} />
              </div>
              <div className="sheet-label">Settimana</div>
              <Days f={f} now={now} n={7} />
            </>
          ) : null}
          {error && (
            <button className="chip ww-retry" onClick={retry}>
              <Icon name="refresh" size={13} className={loading ? "pb-spin" : ""} />
              Aggiornamento non riuscito: {error}. Riprova
              <Old at={at} error={error} />
            </button>
          )}
        </div>
      </Sheet>
      {city.sheet}
    </>
  );
}

/** Il widget: temperatura grande, e quanto ci sta sotto (le ore, poi i giorni: decide w-sky.css). */
export function WeatherWidget({ now }: { now: number }) {
  const { place, weather: w, forecast: f, at, error, retry, loading } = useWeather();
  const [open, setOpen] = useState(false);
  const city = useCityPrompt(place?.name);
  if (!place) return <CityPrompt />;
  if (!w || !f) return <PubWait what={`Meteo · ${place.name}`} error={error} loading={loading} retry={retry} />;
  const s = sky(w.code, w.day);
  return (
    <div className="dk-card ww-card">
      <button className="ww-main" onClick={() => setOpen(true)} aria-label={`${s.text}, ${Math.round(w.temp)} gradi: apri le previsioni`}>
        <span className="ww-now">
          <Icon name={s.icon} size={46} className="gl-sky" />
          <b>{Math.round(w.temp)}°</b>
          <span className="ww-text">
            <span>{s.text}</span>
            <small>
              <Old at={at} error={error} /> {Number.isFinite(w.max) ? `${Math.round(w.max)}° / ${Math.round(w.min)}°` : ""}
            </small>
          </span>
        </span>
        <Hours f={f} at={at} now={now} n={5} />
        <Days f={f} now={now} n={5} />
      </button>
      <button className="ww-city" onClick={city.ask} aria-label={`${place.name}: cambia città`}>
        {place.name}
        <Icon name="pencil" size={11} />
      </button>
      {open && <WeatherSheet onClose={() => setOpen(false)} />}
      {city.sheet}
    </div>
  );
}
