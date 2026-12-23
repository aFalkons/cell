/**
 * Impostazioni di Ghostex sul Mac (`ghostex settings list|set|reset`): le stesse della finestra Settings
 * dell'app desktop, cambiate tramite l'app in esecuzione. Solo le chiavi "agentWritable" del catalogo.
 */

import { BadRequest, cliJson } from "./gx.ts";

type RawSetting = {
  key: string;
  title?: string;
  subtitle?: string;
  tab?: string;
  tabTitle?: string;
  section?: string;
  sectionTitle?: string;
  type: "boolean" | "enum" | "number" | "string";
  default?: unknown;
  options?: { label: string; value: string }[];
  min?: number;
  max?: number;
  step?: number;
  advanced?: boolean;
  agentWritable?: boolean;
  current?: unknown;
  currentSource?: string;
};

export type Setting = {
  key: string;
  title: string;
  subtitle: string;
  tab: string;
  tabTitle: string;
  section: string;
  type: RawSetting["type"];
  options: { label: string; value: string }[] | null;
  min: number | null;
  max: number | null;
  step: number | null;
  advanced: boolean;
  value: unknown;
  defaultValue: unknown;
  changed: boolean;
  /** valore nascosto (sembra una credenziale): si può solo riscrivere */
  masked: boolean;
};

/** Testi che potrebbero essere credenziali: al telefono non si mandano. */
const SECRET = /(api.?key|token|secret|password|credential|private)/i;

let cache: { at: number; list: RawSetting[] } | null = null;

async function catalog(fresh = false): Promise<RawSetting[]> {
  if (!fresh && cache && Date.now() - cache.at < 30_000) return cache.list;
  const r = await cliJson<{ settings?: RawSetting[] }>(["settings", "list", "--json", "--writable"], 30_000);
  cache = { at: Date.now(), list: (r.settings ?? []).filter((s) => s.agentWritable !== false) };
  return cache.list;
}

const toSetting = (s: RawSetting): Setting => {
  const masked = s.type === "string" && SECRET.test(s.key);
  return {
    key: s.key,
    title: s.title ?? s.key,
    subtitle: s.subtitle ?? "",
    tab: s.tab ?? "altro",
    tabTitle: s.tabTitle ?? s.tab ?? "Altro",
    section: s.sectionTitle ?? s.section ?? "",
    type: s.type,
    options: s.options ?? null,
    min: s.min ?? null,
    max: s.max ?? null,
    step: s.step ?? null,
    advanced: !!s.advanced,
    value: masked ? (s.current ? "••••" : "") : s.current,
    defaultValue: masked ? "" : s.default,
    // "cambiata" = diversa dal predefinito (dopo un reset Ghostex può lasciarla scritta nel file, ma uguale)
    changed: JSON.stringify(s.current ?? null) !== JSON.stringify(s.default ?? null),
    masked,
  };
};

export async function listSettings(fresh = false) {
  const list = (await catalog(fresh)).map(toSetting);
  // Le schede nell'ordine del catalogo (lo stesso della finestra Settings di Ghostex)
  const tabs: { id: string; title: string; count: number }[] = [];
  for (const s of list) {
    const t = tabs.find((x) => x.id === s.tab);
    if (t) t.count++;
    else tabs.push({ id: s.tab, title: s.tabTitle, count: 1 });
  }
  return { tabs, settings: list };
}

/** Il valore come lo vuole la CLI, controllato sul catalogo (tipo, opzioni, limiti). */
export function settingValue(s: Pick<RawSetting, "type" | "options" | "min" | "max">, value: unknown): string {
  switch (s.type) {
    case "boolean":
      if (typeof value !== "boolean") throw new BadRequest("serve vero o falso");
      return String(value);
    case "enum": {
      const v = String(value);
      if (!s.options?.some((o) => o.value === v)) throw new BadRequest("valore non tra quelli possibili");
      return v;
    }
    case "number": {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new BadRequest("serve un numero");
      if (s.options?.length && !s.options.some((o) => Number(o.value) === n)) throw new BadRequest("valore non tra quelli possibili");
      if ((s.min != null && n < s.min) || (s.max != null && n > s.max)) throw new BadRequest(`deve stare tra ${s.min} e ${s.max}`);
      return String(n);
    }
    case "string": {
      const v = String(value ?? "");
      if (v.length > 2000) throw new BadRequest("testo troppo lungo");
      // la CLI legge gli argomenti: un valore che comincia con "-" sembrerebbe un'opzione
      if (v.startsWith("-")) throw new BadRequest("il testo non può cominciare con -");
      return v;
    }
  }
}

async function find(key: unknown): Promise<RawSetting> {
  const k = String(key ?? "");
  if (!/^[A-Za-z][\w.]{0,80}$/.test(k)) throw new BadRequest("impostazione non valida");
  const s = (await catalog()).find((x) => x.key === k);
  if (!s) throw new BadRequest("impostazione sconosciuta");
  return s;
}

export async function setSetting(key: unknown, value: unknown) {
  const s = await find(key);
  await cliJson(["settings", "set", s.key, settingValue(s, value), "--json"], 30_000);
  const fresh = (await catalog(true)).find((x) => x.key === s.key);
  return fresh ? toSetting(fresh) : null;
}

export async function resetSetting(key: unknown) {
  const s = await find(key);
  await cliJson(["settings", "reset", s.key, "--json"], 30_000);
  const fresh = (await catalog(true)).find((x) => x.key === s.key);
  return fresh ? toSetting(fresh) : null;
}
