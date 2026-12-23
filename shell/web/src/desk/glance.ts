// I dati della fascia in alto della Home: quote di Claude e stato del Mac (dall'hub, hub/status.ts) e meteo
// (Open-Meteo, gratuito e senza chiavi, chiesto dal telefono per la città che scegli tu).
import { createContext, useContext, useEffect, useReducer, useState } from "react";
import type { IconName } from "../icons";

/**
 * La pagina dei Tasti che stai guardando. Le pagine sono tutte montate (si scorrono col dito): quelle fuori vista
 * chiedono i dati una volta, così scorrendo li trovi già, e continuano ad aggiornarli solo quando ci arrivi.
 */
export const PageLive = createContext(true);

async function get<T>(path: string): Promise<T> {
  const r = await fetch(path);
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(d.error ?? `l'hub ha risposto ${r.status}`);
  return d;
}

// ------------------------------------------------------------------ quote di Claude

export type Limit = { kind: "session" | "weekly" | "weekly_model" | "other"; label: string; percent: number; resetsAt: number | null; windowSec: number | null };
export type Quota = { plan: string; limits: Limit[]; updatedAt: number | null; error?: string };

/** L'hub le richiede ad Anthropic al massimo ogni 3 minuti: qui basta chiedere all'hub ogni minuto. */
export const useQuota = () => useSharedPoll<Quota>("/api/quota", 60_000);

/**
 * "A questo ritmo": se continuando come finora il limite si esaurisce prima del reset, fra quanto (ms).
 * null se ce la fai, o se è troppo presto per dirlo (meno di 10 minuti nella finestra o uso minimo).
 */
export function runsOutIn(l: Limit, now = Date.now()): number | null {
  if (!l.resetsAt || !l.windowSec || l.percent <= 0) return null;
  const left = l.resetsAt - now;
  const elapsed = l.windowSec * 1000 - left;
  if (elapsed < 10 * 60_000 || l.percent < 5) return null;
  if (l.percent >= 100) return 0;
  const toFull = ((100 - l.percent) / l.percent) * elapsed;
  return toFull < left ? toFull : null;
}

/** "2h 10m", "3g 4h", "12m" */
export function span(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  return `${Math.floor(h / 24)}g${h % 24 ? ` ${h % 24}h` : ""}`;
}

// ------------------------------------------------------------------ stato del Mac

export type MacStats = {
  cpu: number | null;
  mem: { used: number; total: number } | null;
  battery: { percent: number; charging: boolean; plugged: boolean } | null;
  net: { rx: number; tx: number } | null;
  disk?: { used: number; total: number } | null;
  at: number;
};
export const useMac = () => useSharedPoll<MacStats>("/api/mac", 3000);

export const gb = (b: number) => `${(b / 2 ** 30).toFixed(b < 10 * 2 ** 30 ? 1 : 0)}`;
/** Velocità compatta per la fascia della Home: "117K", "1.2M". */
export function rateShort(bps: number): string {
  if (bps < 1024) return `${bps}B`;
  if (bps < 1024 ** 2) return `${Math.round(bps / 1024)}K`;
  return `${(bps / 1024 ** 2).toFixed(1)}M`;
}
export function rate(bps: number): string {
  if (bps < 1024) return `${bps} B/s`;
  if (bps < 1024 ** 2) return `${Math.round(bps / 1024)} KB/s`;
  return `${(bps / 1024 ** 2).toFixed(1)} MB/s`;
}

// ------------------------------------------------------------------ meteo

export type Place = { name: string; lat: number; lon: number };
export type Weather = { temp: number; code: number; day: boolean; max: number; min: number; at: number };
const PLACE = "cell.weather.place";

const read = <T>(k: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? "null") as T | null;
  } catch {
    return null;
  }
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* niente memoria: si richiede alla prossima apertura */
  }
};

/** Codici WMO di Open-Meteo → parola e icona. */
export function sky(code: number, day = true): { text: string; icon: IconName } {
  if (code === 0) return { text: day ? "Sereno" : "Notte serena", icon: day ? "sun" : "moon" };
  if (code <= 2) return { text: "Poco nuvoloso", icon: "cloudSun" };
  if (code === 3) return { text: "Nuvoloso", icon: "cloud" };
  if (code === 45 || code === 48) return { text: "Nebbia", icon: "cloudFog" };
  if (code >= 51 && code <= 57) return { text: "Pioviggine", icon: "cloudRain" };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return { text: code >= 80 ? "Rovesci" : "Pioggia", icon: "cloudRain" };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { text: "Neve", icon: "cloudSnow" };
  if (code >= 95) return { text: "Temporale", icon: "cloudLightning" };
  return { text: "—", icon: "cloud" };
}

/** Il nome della città → coordinate (geocoding di Open-Meteo, in italiano). */
export async function findPlace(name: string): Promise<Place> {
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=it&format=json&name=${encodeURIComponent(name)}`);
  const d = (await r.json()) as { results?: { name: string; latitude: number; longitude: number; admin1?: string }[] };
  const p = d.results?.[0];
  if (!p) throw new Error(`Non trovo "${name}"`);
  return { name: p.name, lat: p.latitude, lon: p.longitude };
}

/** Si sceglie la città in un widget qualsiasi: tutti gli altri (meteo, previsioni, sole e luna, aria) la vedono subito. */
const PLACE_EVENT = "cell:weatherPlace";
function onPlaceChange(fn: () => void) {
  window.addEventListener(PLACE_EVENT, fn);
  return () => window.removeEventListener(PLACE_EVENT, fn);
}

/** La città del meteo, aggiornata quando la si cambia da un altro widget. */
export function usePlace(): Place | null {
  const [place, setPlace] = useState<Place | null>(() => read<Place>(PLACE));
  useEffect(() => onPlaceChange(() => setPlace(read<Place>(PLACE))), []);
  return place;
}

/** Cerca la città e la salva per tutti i widget. */
export async function choosePlace(name: string): Promise<Place> {
  const p = await findPlace(name);
  write(PLACE, p);
  window.dispatchEvent(new Event(PLACE_EVENT));
  return p;
}

/** La risposta di Open-Meteo per una città: una sola per meteo, previsioni, sole e luna. Le ore sono quelle della città. */
export type Forecast = {
  utc_offset_seconds: number;
  current?: { time: string; temperature_2m: number; apparent_temperature: number; weather_code: number; is_day: number };
  hourly?: { time: string[]; temperature_2m: number[]; weather_code: number[]; precipitation_probability: (number | null)[]; is_day: number[] };
  daily?: { time: string[]; weather_code: number[]; temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max: (number | null)[]; sunrise: string[]; sunset: string[]; daylight_duration: number[] };
};
const forecastUrl = (p: Place) =>
  `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}&timezone=auto&forecast_days=7` +
  "&current=temperature_2m,apparent_temperature,weather_code,is_day" +
  "&hourly=temperature_2m,weather_code,precipitation_probability,is_day" +
  "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,daylight_duration";

/** Meteo e previsioni della città scelta, ogni quarto d'ora. */
export function useForecast() {
  const place = usePlace();
  return { place, ...usePublicJson<Forecast>(place ? forecastUrl(place) : null, 15 * 60_000) };
}

/** Un'ora scritta da Open-Meteo ("2026-12-17T13:00", locale della città) come istante. */
export const placeTime = (t: string, f: Forecast) => Date.parse(`${t}:00Z`) - f.utc_offset_seconds * 1000;
/** La prima ora da mostrare (quella in corso) e il primo giorno (oggi, nella città): una risposta vecchia parte da dopo. */
export const hourNow = (f: Forecast, now = Date.now()) => f.hourly?.time.findIndex((t) => placeTime(t, f) > now - 3_600_000) ?? -1;
export const dayNow = (f: Forecast, now = Date.now()) => {
  const day = new Date(now + f.utc_offset_seconds * 1000).toISOString().slice(0, 10);
  return f.daily?.time.findIndex((t) => t >= day) ?? -1;
};

/** Il meteo di adesso. Senza rete da più di un'ora, "adesso" lo dicono le previsioni già scaricate. */
export function weatherNow(f: Forecast, at: number, now = Date.now()): Weather | null {
  const h = now - at > 3_600_000 || !f.current ? hourNow(f, now) : -1;
  const c = h >= 0 && f.hourly ? { temp: f.hourly.temperature_2m[h], code: f.hourly.weather_code[h], day: f.hourly.is_day[h] === 1 } : f.current ? { temp: f.current.temperature_2m, code: f.current.weather_code, day: f.current.is_day === 1 } : null;
  const d = dayNow(f, now);
  return c && { ...c, max: f.daily?.temperature_2m_max[d] ?? NaN, min: f.daily?.temperature_2m_min[d] ?? NaN, at };
}

export function useWeather() {
  const { place, data, at, error, retry, loading } = useForecast();
  return { place, weather: data ? weatherNow(data, at) : null, error, choose: choosePlace, forecast: data, at, retry, loading };
}

/** La città scelta per il meteo (la stessa per previsioni, sole e luna, aria). */
export const savedPlace = () => read<Place>(PLACE);

// ------------------------------------------------------------------ dati pubblici (meteo, notizie, cambi…)

const PUB = "cell.pub:";
const PUB_KEEP = 3 * 86_400_000; // dopo tre giorni una risposta non serve più nemmeno senza rete
const PUB_MAX = 80; // ogni storia di Hacker News è una voce: senza un tetto la memoria si riempie
/** dopo un errore si riprova presto, poi sempre più di rado (mai più di rado del giro normale) */
const RETRY = [5_000, 15_000, 60_000, 5 * 60_000];
const TIMEOUT = 15_000;

/** Quando è stata salvata ogni voce. Alla prima lettura si tolgono le vecchie e quelle senza data (di prima). */
let pubIndex: Map<string, number> | null = null;
function pubSaved(): Map<string, number> {
  if (pubIndex) return pubIndex;
  pubIndex = new Map();
  try {
    localStorage.removeItem("cell.weather.last"); // il meteo ora sta con le altre
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith(PUB)) continue;
      const t = read<{ t?: number }>(k)?.t;
      if (typeof t === "number" && Date.now() - t < PUB_KEEP) pubIndex.set(k, t);
      else localStorage.removeItem(k);
    }
  } catch {
    /* niente memoria: si vive di richieste */
  }
  return pubIndex;
}
function pubSave(url: string, d: unknown, t: number) {
  const saved = pubSaved();
  const k = PUB + url;
  saved.delete(k); // rimessa in fondo: le prime sono le più vecchie
  saved.set(k, t);
  const old = [...saved].sort((a, b) => a[1] - b[1]).slice(0, Math.max(0, saved.size - PUB_MAX));
  try {
    for (const [x] of old) {
      saved.delete(x);
      localStorage.removeItem(x);
    }
  } catch {
    /* vedi sopra */
  }
  write(k, { t, d });
}

type Pub = { url: string; data: unknown; at: number; error: string | null; fails: number; hard: boolean; loading: boolean; every: number; subs: Set<() => void>; timer?: ReturnType<typeof setTimeout> };
const pubs = new Map<string, Pub>();
function pubEntry(url: string): Pub {
  let e = pubs.get(url);
  if (!e) {
    const s = pubSaved().has(PUB + url) ? read<{ t: number; d: unknown }>(PUB + url) : null;
    pubs.set(url, (e = { url, data: s?.d ?? null, at: s?.t ?? 0, error: null, fails: 0, hard: false, loading: false, every: Infinity, subs: new Set() }));
  }
  return e;
}

/** Cosa è andato storto, in parole. */
function pubError(x: unknown): string {
  if (x instanceof DOMException && x.name === "AbortError") return "non risponde";
  if (x instanceof SyntaxError) return "risposta illeggibile";
  if (x instanceof TypeError) return navigator.onLine ? "non si raggiunge" : "senza rete";
  return (x as Error).message;
}

async function pubLoad(e: Pub) {
  // nascosta non chiede niente: tornando visibile ci pensa pubWake
  if (e.loading || document.visibilityState !== "visible") return;
  clearTimeout(e.timer);
  e.loading = true;
  e.hard = false;
  e.subs.forEach((f) => f());
  const stop = new AbortController();
  const limit = setTimeout(() => stop.abort(), TIMEOUT);
  try {
    const r = await fetch(e.url, { signal: stop.signal });
    e.hard = r.status >= 400 && r.status < 500 && r.status !== 429 && r.status !== 408; // richiesta sbagliata: inutile insistere
    if (!r.ok) throw new Error(r.status === 429 ? "troppe richieste" : r.status >= 500 ? `guasto del servizio (${r.status})` : `risposta ${r.status}`);
    e.data = await r.json();
    e.at = Date.now();
    e.error = null;
    e.fails = 0;
    pubSave(e.url, e.data, e.at);
  } catch (x) {
    e.error = pubError(x);
    e.fails++;
  }
  clearTimeout(limit);
  e.loading = false;
  e.subs.forEach((f) => f());
  pubSchedule(e);
}

/** Il prossimo giro: subito se i dati mancano o sono vecchi, dopo un errore con l'attesa che cresce. */
function pubSchedule(e: Pub) {
  clearTimeout(e.timer);
  if (!e.subs.size || e.loading) return;
  const wait = e.error ? Math.min(e.every, RETRY[e.hard ? RETRY.length - 1 : Math.min(e.fails, RETRY.length) - 1]) : e.at + e.every - Date.now();
  if (wait <= 0) void pubLoad(e);
  else e.timer = setTimeout(() => void pubLoad(e), wait);
}

/** La pagina torna visibile o torna la rete: si rifà ciò che era fallito o è invecchiato nel frattempo. */
function pubWake() {
  if (document.visibilityState !== "visible") return;
  for (const e of pubs.values()) {
    if (!e.subs.size) continue;
    if (e.error) void pubLoad(e);
    else pubSchedule(e);
  }
}
document.addEventListener("visibilitychange", pubWake);
for (const ev of ["online", "pageshow", "cell:resume"]) window.addEventListener(ev, pubWake);

function pubSubscribe(url: string, every: number, fn: () => void) {
  const e = pubEntry(url);
  e.every = Math.min(e.every, every);
  e.subs.add(fn);
  fn(); // fra il disegno e qui può essere arrivata la risposta
  if (!e.error || !e.timer) pubSchedule(e);
  return () => {
    e.subs.delete(fn);
    if (e.subs.size) return;
    clearTimeout(e.timer);
    e.timer = undefined;
    // resta in memoria un attimo: cambiando sezione e tornando si ritrova tutto com'era
    setTimeout(() => !e.subs.size && pubs.get(url) === e && pubs.delete(url), 60_000);
  };
}

/**
 * Un'API pubblica (Open-Meteo, Hacker News, BCE, CoinGecko) chiesta dal dispositivo ogni `every` ms mentre la pagina è
 * visibile. Chi chiede lo stesso indirizzo divide una richiesta sola; dopo un errore si riprova da soli. L'ultima
 * risposta resta salvata: `data` può quindi esserci insieme a `error`, e `at` dice di quando è.
 */
export function usePublicJson<T>(url: string | null, every = 30 * 60_000): { data: T | null; error: string | null; at: number; loading: boolean; retry: () => void } {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => (url ? pubSubscribe(url, every, bump) : undefined), [url, every]);
  const e = url ? pubEntry(url) : null;
  return { data: (e?.data as T) ?? null, error: e?.error ?? null, at: e?.at ?? 0, loading: e?.loading ?? false, retry: () => void (e && pubLoad(e)) };
}

// ------------------------------------------------------------------ interrogazioni condivise

type Shared = { url: string; every: number; data: unknown; error: string | null; at: number; tries: number; busy: boolean; again: boolean; live: number; subs: Set<() => void>; timer?: ReturnType<typeof setTimeout> };
// resta anche quando nessuno guarda: tornando sulla pagina si rivede subito l'ultimo dato, e intanto si aggiorna
const shared = new Map<string, Shared>();
/** Dopo un errore si riprova presto, poi sempre meno spesso (mai più spesso del giro normale). */
const HUB_RETRY = [3000, 8000, 20_000, 60_000];

function tell(s: Shared) {
  s.subs.forEach((f) => f());
}
async function loadShared(s: Shared): Promise<void> {
  if (s.busy) return;
  s.busy = true;
  clearTimeout(s.timer);
  try {
    s.data = await get(s.url);
    s.error = null;
    s.tries = 0;
  } catch (e) {
    s.error = e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message;
    s.tries++;
  }
  s.at = Date.now();
  s.busy = false;
  if (s.again) return ((s.again = false), tell(s), loadShared(s));
  plan(s);
  tell(s);
}
/** Il prossimo giro, se qualcuno sta guardando. */
function plan(s: Shared) {
  clearTimeout(s.timer);
  if (!s.live || document.visibilityState !== "visible") return;
  const wait = s.tries ? Math.max(Math.min(s.every, HUB_RETRY[0]), Math.min(s.every, HUB_RETRY[Math.min(s.tries, HUB_RETRY.length) - 1])) : s.every;
  s.timer = setTimeout(() => void loadShared(s), Math.max(0, s.at + wait - Date.now()));
}
// tornando all'app (o quando torna la rete) chi è scaduto si aggiorna subito, senza aspettare il suo giro
const wake = () => shared.forEach(plan);
document.addEventListener("visibilitychange", wake);
addEventListener("online", () => shared.forEach((s) => s.live && s.error && void loadShared(s)));

/**
 * Chiede `url` all'hub ogni `every` ms finché almeno un widget in vista lo usa: più widget (grafico e anello della
 * CPU, per esempio) fanno una richiesta sola. `refresh()` richiede subito (o appena finita quella in corso: dopo
 * un'azione serve lo stato di adesso, non quello di prima).
 */
export function useSharedPoll<T>(url: string | null, every = 3000): { data: T | null; error: string | null; refresh: () => void } {
  const [, bump] = useState(0);
  const live = useContext(PageLive);
  useEffect(() => {
    if (!url) return;
    let s = shared.get(url);
    if (!s) shared.set(url, (s = { url, every, data: null, error: null, at: 0, tries: 0, busy: false, again: false, live: 0, subs: new Set() }));
    const entry = s;
    const fn = () => bump((x) => x + 1);
    entry.subs.add(fn);
    if (live) entry.live++;
    if (live) plan(entry);
    else if (!entry.at) void loadShared(entry);
    return () => {
      entry.subs.delete(fn);
      if (live && !--entry.live) clearTimeout(entry.timer);
    };
  }, [url, every, live]);
  const s = url ? shared.get(url) : undefined;
  return { data: (s?.data as T) ?? null, error: s?.error ?? null, refresh: () => void (s && (s.busy ? (s.again = true) : loadShared(s))) };
}
