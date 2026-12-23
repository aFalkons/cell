/**
 * Modello, effort, modalità e fast mode di una sessione.
 *
 * Il catalogo dei modelli (`agent-model-catalog.json`) gxserver lo scarica da GitHub e lo tiene in memoria, con una
 * copia dentro il proprio eseguibile come riserva: Ghostex 10.45 non ha un metodo per leggerlo. L'hub estrae quella
 * copia (è anche quella giusta per la versione installata) e la rilegge solo se l'eseguibile cambia.
 */

import { statSync } from "node:fs";
import { BadRequest } from "./gx.ts";

const GXSERVER = "/Applications/Ghostex.app/Contents/Resources/Web/gxserver/bin/gxserver";
const MARK = '"_readme": "Do not edit blind. docs/important/agent-model-catalog.md';

export type CatalogModel = { value: string; label: string; description?: string; default?: boolean; efforts?: string[]; defaultEffort?: string; fastMode?: boolean };
type CatalogAgent = { name: string; efforts?: string[]; defaultEffort?: string; fastMode?: { available?: boolean; notes?: string }; models?: CatalogModel[] };
type Catalog = { schemaVersion: number; updatedAt: string; effortLabels?: Record<string, string>; agents: Record<string, CatalogAgent> };

let cached: { mtimeMs: number; catalog: Catalog | null } | null = null;

export async function catalog(): Promise<Catalog | null> {
  let mtimeMs = 0;
  try {
    mtimeMs = statSync(GXSERVER).mtimeMs;
  } catch {
    return null;
  }
  if (cached && cached.mtimeMs === mtimeMs) return cached.catalog;
  let found: Catalog | null = null;
  try {
    const bin = Buffer.from(await Bun.file(GXSERVER).arrayBuffer());
    const at = bin.indexOf(MARK);
    const start = at < 0 ? -1 : bin.lastIndexOf("{", at);
    if (start >= 0) {
      // JSON.parse vuole la fine esatta: si cerca la graffa che chiude contando quelle aperte (fuori dalle stringhe)
      const text = bin.subarray(start, start + 1_000_000).toString("utf8");
      let depth = 0;
      let inString = false;
      let end = -1;
      for (let i = 0; i < text.length && end < 0; i++) {
        const c = text[i];
        if (inString) {
          if (c === "\\") i++;
          else if (c === '"') inString = false;
        } else if (c === '"') inString = true;
        else if (c === "{") depth++;
        else if (c === "}" && --depth === 0) end = i + 1;
      }
      if (end > 0) found = JSON.parse(text.slice(0, end)) as Catalog;
    }
  } catch {
    found = null;
  }
  cached = { mtimeMs, catalog: found };
  return found;
}

/** Le modalità non stanno nel catalogo: i valori della CLI (`--mode` / `--permissions`). */
const MODES: Record<string, { flag: "mode" | "permissions"; values: { value: string; label: string; hint: string }[] }> = {
  claude: {
    flag: "mode",
    values: [
      { value: "manual", label: "Manuale", hint: "chiede prima di ogni modifica e comando" },
      { value: "accept-edits", label: "Accetta modifiche", hint: "modifica i file da solo, chiede per i comandi" },
      { value: "auto", label: "Auto", hint: "decide da solo cosa è sicuro" },
      { value: "plan", label: "Piano", hint: "solo lettura: prepara un piano" },
      { value: "bypass", label: "Bypass", hint: "nessuna conferma" },
    ],
  },
  codex: {
    flag: "permissions",
    values: [
      { value: "ask-for-approval", label: "Chiedi approvazione", hint: "chiede prima di agire" },
      { value: "approve-for-me", label: "Approva per me", hint: "decide da solo nel progetto" },
      { value: "full-access", label: "Accesso completo", hint: "nessuna conferma" },
      { value: "read-only", label: "Sola lettura", hint: "non modifica niente" },
    ],
  },
  antigravity: {
    flag: "mode",
    values: [
      { value: "default", label: "Predefinita", hint: "" },
      { value: "accept-edits", label: "Accetta modifiche", hint: "" },
      { value: "auto", label: "Auto", hint: "" },
      { value: "plan", label: "Piano", hint: "" },
    ],
  },
};

/**
 * Claude Code: Ghostex 10.45 cambia l'effort pilotando lo slider di `/effort`, che con Claude Code 2.1.330 non riconosce
 * più ("did not confirm the effort slider step") e lo lascia aperto. Per Claude l'effort passa quindi da `/effort <livello>`,
 * che però lo salva anche come predefinito per le nuove sessioni (lo dice Claude stesso). Ultracode non è un livello ma un
 * interruttore a parte (`/effort ultracode`, `/effort ultracode off`) che fa partire workflow costosi: dal menu si toglie.
 */
const EFFORT_BY_COMMAND = new Set(["claude"]);
const HIDDEN_EFFORTS: Record<string, string[]> = { claude: ["ultracode"] };

/** Il menu per un agente: modelli con i loro effort, fast mode, modalità. */
export async function modelMenu(agent: string) {
  const cat = await catalog();
  const a = cat?.agents[agent];
  const hidden = HIDDEN_EFFORTS[agent] ?? [];
  return {
    agent,
    known: !!a,
    /** l'effort cambia anche il predefinito per le nuove sessioni */
    effortIsDefault: EFFORT_BY_COMMAND.has(agent),
    models: (a?.models ?? []).map((m) => ({
      value: m.value,
      label: m.label,
      description: m.description ?? "",
      efforts: (m.efforts ?? a?.efforts ?? []).filter((e) => !hidden.includes(e)),
      defaultEffort: m.defaultEffort ?? a?.defaultEffort ?? null,
      fast: !!m.fastMode && !!a?.fastMode?.available,
    })),
    effortLabels: cat?.effortLabels ?? {},
    fastNotes: a?.fastMode?.available ? (a.fastMode.notes ?? "") : "",
    modes: MODES[agent]?.values ?? [],
  };
}

export type ModelChange = { model?: unknown; effort?: unknown; currentModel?: unknown; mode?: unknown; fast?: unknown; defer?: unknown };

/**
 * Cosa fare per un cambio: le opzioni di `select-session-chat-model` (controllate sul catalogo) e gli eventuali comandi
 * da scrivere nella sessione (per Claude l'effort, vedi sopra).
 */
export async function modelPlan(agent: string, b: ModelChange): Promise<{ select: string[]; commands: string[] }> {
  const menu = await modelMenu(agent);
  const args: string[] = [];
  const commands: string[] = [];
  const byCommand = EFFORT_BY_COMMAND.has(agent);
  // Gli altri agenti vogliono il modello insieme all'effort: se non cambia, si usa quello attuale
  const modelValue = b.model ?? (b.effort != null && !byCommand ? b.currentModel : undefined);
  if (b.effort != null && modelValue == null && !byCommand) throw new BadRequest("per cambiare l'effort serve anche il modello");
  const m = modelValue != null ? menu.models.find((x) => x.value === modelValue) : undefined;
  if (modelValue != null && !m) throw new BadRequest("modello non valido per questo agente");
  if (b.effort != null) {
    const allowed = m?.efforts ?? [...new Set(menu.models.flatMap((x) => x.efforts))];
    if (!allowed.includes(String(b.effort))) throw new BadRequest("effort non valido per questo modello");
  }
  if (m) {
    args.push(`--model=${m.value}`);
    if (b.effort != null && !byCommand) args.push(`--effort=${b.effort}`);
    // Solo questa sessione, senza toccare il predefinito dell'agente (dove la CLI lo permette)
    if (["claude", "codex", "opencode"].includes(agent)) args.push("--scope", "session");
  }
  if (b.mode != null) {
    const modes = MODES[agent];
    if (!modes?.values.some((v) => v.value === b.mode)) throw new BadRequest("modalità non valida per questo agente");
    args.push(`--${modes.flag}=${b.mode}`);
  }
  if (typeof b.fast === "boolean") args.push("--fast-mode", b.fast ? "on" : "off");
  if (b.effort != null && byCommand) commands.push(`/effort ${b.effort}`);
  if (!args.length && !commands.length) throw new BadRequest("niente da cambiare");
  if (args.length && b.defer === true) args.push("--defer");
  return { select: args, commands };
}
