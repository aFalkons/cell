// Fusi orari per nome di città: "Londra", "New York", "Tokyo"… o il nome IANA ("Asia/Tokyo"), e il conto di ora,
// giorno e differenza con qui. Funzioni pure, senza React.

/** Le città che un italiano scrive e che nel nome IANA sono diverse o mancano (chiavi già normalizzate con `norm`). */
const CITY: Record<string, string> = {
  londra: "Europe/London",
  parigi: "Europe/Paris",
  berlino: "Europe/Berlin",
  "monaco di baviera": "Europe/Berlin",
  francoforte: "Europe/Berlin",
  madrid: "Europe/Madrid",
  barcellona: "Europe/Madrid",
  lisbona: "Europe/Lisbon",
  dublino: "Europe/Dublin",
  bruxelles: "Europe/Brussels",
  amsterdam: "Europe/Amsterdam",
  zurigo: "Europe/Zurich",
  ginevra: "Europe/Zurich",
  milano: "Europe/Rome",
  roma: "Europe/Rome",
  vienna: "Europe/Vienna",
  praga: "Europe/Prague",
  varsavia: "Europe/Warsaw",
  atene: "Europe/Athens",
  stoccolma: "Europe/Stockholm",
  copenaghen: "Europe/Copenhagen",
  mosca: "Europe/Moscow",
  kiev: "Europe/Kiev",
  istanbul: "Europe/Istanbul",
  reykjavik: "Atlantic/Reykjavik",
  canarie: "Atlantic/Canary",
  dubai: "Asia/Dubai",
  "abu dhabi": "Asia/Dubai",
  doha: "Asia/Qatar",
  riad: "Asia/Riyadh",
  gerusalemme: "Asia/Jerusalem",
  "tel aviv": "Asia/Jerusalem",
  "il cairo": "Africa/Cairo",
  cairo: "Africa/Cairo",
  "citta del capo": "Africa/Johannesburg",
  tunisi: "Africa/Tunis",
  nairobi: "Africa/Nairobi",
  delhi: "Asia/Kolkata",
  "nuova delhi": "Asia/Kolkata",
  mumbai: "Asia/Kolkata",
  bangalore: "Asia/Kolkata",
  bangkok: "Asia/Bangkok",
  bali: "Asia/Makassar",
  giacarta: "Asia/Jakarta",
  singapore: "Asia/Singapore",
  pechino: "Asia/Shanghai",
  shanghai: "Asia/Shanghai",
  shenzhen: "Asia/Shanghai",
  "hong kong": "Asia/Hong_Kong",
  tokyo: "Asia/Tokyo",
  tokio: "Asia/Tokyo",
  osaka: "Asia/Tokyo",
  seul: "Asia/Seoul",
  sydney: "Australia/Sydney",
  melbourne: "Australia/Melbourne",
  auckland: "Pacific/Auckland",
  honolulu: "Pacific/Honolulu",
  hawaii: "Pacific/Honolulu",
  "new york": "America/New_York",
  nyc: "America/New_York",
  boston: "America/New_York",
  washington: "America/New_York",
  miami: "America/New_York",
  atlanta: "America/New_York",
  toronto: "America/Toronto",
  chicago: "America/Chicago",
  austin: "America/Chicago",
  dallas: "America/Chicago",
  denver: "America/Denver",
  "los angeles": "America/Los_Angeles",
  "san francisco": "America/Los_Angeles",
  "silicon valley": "America/Los_Angeles",
  seattle: "America/Los_Angeles",
  "las vegas": "America/Los_Angeles",
  vancouver: "America/Vancouver",
  "citta del messico": "America/Mexico_City",
  "san paolo": "America/Sao_Paulo",
  "rio de janeiro": "America/Sao_Paulo",
  "buenos aires": "America/Argentina/Buenos_Aires",
  utc: "UTC",
  gmt: "UTC",
};

/** Come chiamare in italiano i fusi scritti col nome IANA. */
const LABEL: Record<string, string> = {
  "Europe/London": "Londra",
  "Europe/Paris": "Parigi",
  "Europe/Berlin": "Berlino",
  "Europe/Lisbon": "Lisbona",
  "Europe/Rome": "Roma",
  "Europe/Moscow": "Mosca",
  "Europe/Athens": "Atene",
  "Asia/Seoul": "Seul",
  "Asia/Kolkata": "India",
  "Africa/Cairo": "Il Cairo",
  "America/Sao_Paulo": "San Paolo",
  "America/Mexico_City": "Città del Messico",
};

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

let byLast: Map<string, string> | null = null;
/** L'ultimo pezzo di ogni nome IANA ("kuala lumpur" → Asia/Kuala_Lumpur), costruito una volta se serve. */
function lastParts(): Map<string, string> {
  if (byLast) return byLast;
  byLast = new Map();
  try {
    const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    for (const z of all) byLast.set(norm(z.split("/").pop()!), z);
  } catch {
    /* motore vecchio: restano il dizionario e i nomi IANA scritti per intero */
  }
  return byLast;
}

const valid = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export type City = { label: string; tz: string | null };

/** "Londra", "kuala lumpur", "America/New_York" → fuso e nome da mostrare; tz null se non la conosco. */
export function cityOf(text: string): City {
  const t = text.trim();
  if (/^[A-Za-z]+\/\S/.test(t)) {
    const tz = t.replace(/ /g, "_");
    return { label: LABEL[tz] ?? tz.split("/").pop()!.replace(/_/g, " "), tz: valid(tz) ? tz : null };
  }
  const k = norm(t);
  const tz = CITY[k] ?? lastParts().get(k) ?? null;
  // il nome resta come l'hai scritto, con le iniziali maiuscole se era tutto minuscolo
  const label = t === t.toLowerCase() && k.length > 3 ? t.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase()) : t;
  return { label, tz: tz && valid(tz) ? tz : null };
}

/** La data e l'ora lette in un fuso, come istante "finto" UTC: si confrontano fra loro con una sottrazione. */
function wall(at: number, tz?: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at)).map((x) => [x.type, x.value]),
  );
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
}

export type ZoneTime = { time: string; /** 1 = là è già domani, -1 = è ancora ieri */ day: number; /** minuti avanti (o indietro) rispetto a qui */ diff: number };

/** L'ora in un fuso, se là è un altro giorno (a date intere: regge il cambio di mese e d'anno) e di quanto differisce. */
export function zoneTime(tz: string, at: number, here?: string): ZoneTime {
  const there = wall(at, tz);
  const mine = wall(at, here);
  const day = (x: number) => Math.floor(x / 86_400_000);
  const d = new Date(there);
  return { time: `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`, day: day(there) - day(mine), diff: Math.round((there - mine) / 60_000) };
}

/** "+6 h", "−3 h 30", "stessa ora" */
export function diffText(min: number): string {
  if (!min) return "stessa ora";
  const a = Math.abs(min);
  return `${min > 0 ? "+" : "−"}${Math.floor(a / 60)} h${a % 60 ? ` ${a % 60}` : ""}`;
}
