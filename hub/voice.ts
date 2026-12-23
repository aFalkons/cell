/**
 * Parla: la conversazione a voce della Plancia. L'iPad manda il microfono in pacchetti da 40 ms su un WebSocket
 * (/api/voice) e qui succede tutto il resto, sul Mac:
 *  - orecchie: `cellvoice listen` (helper Swift, riconoscimento vocale di Apple) scrive il testo mentre parli;
 *  - fine del turno: un rilevatore di voce a energia, con più pazienza se l'ultima parola lascia la frase aperta ("e", "che"…);
 *  - cervello: llama-server con un modello piccolo, tenuto acceso finché parli. Mentre parli gli si fa già leggere quello
 *    che hai detto (la cache del prompt), e appena ti fermi comincia a rispondere, prima ancora di essere sicuro che hai
 *    finito: se riprendi a parlare la risposta si butta, se no è già pronta;
 *  - bocca: `cellvoice speak` (voce del Mac), frase per frase, rimandata all'iPad in PCM 24 kHz;
 *  - strumenti: mostrare una sezione o un agente, leggere lo stato degli agenti, chiedere a Claude, scrivere a un agente
 *    (solo dopo un sì detto a voce).
 */
import type { ServerWebSocket, Subprocess } from "bun";
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readChat, sendMessage, type ChatDoc } from "./chat";
import { readDeck, runAction, type Action, type Deck, type Key, type Page, type Widget } from "./deck";
import { inventory, onInventory, type Inventory, type Project, type Session } from "./inventory";
import { getMac, type MacStats } from "./status";
import { CONFIG } from "./paths";

export type VoiceData = { kind: "voice"; who: string; untrack?: () => void };

const SOURCE = join(import.meta.dir, "helpers/cellvoice.swift");
const BIN_DIR = join(homedir(), ".cache/cell-agent/bin");
const BIN = join(BIN_DIR, "cellvoice");
export const MODELS_DIR = join(CONFIG, "models");
const LLM_PORT = Number(process.env.VOICE_LLM_PORT || 8791);
const LOCALE = process.env.VOICE_LOCALE || "it-IT";
const CLAUDE_MODEL = process.env.VOICE_CLAUDE_MODEL || "sonnet";
/** in ordine di preferenza; VOICE_MODEL sceglie un file preciso (nome in models/ o percorso intero) */
export const MODEL_FILES = ["Ministral-3-3B-Instruct-2512-Q4_K_M.gguf", "Qwen3-4B-Instruct-2507-Q4_K_M.gguf", "Qwen3.5-4B-Q4_K_M.gguf"];
/** il modello resta in memoria per un po' dopo l'ultima conversazione: riaprire Parla non deve ricaricarlo */
const LLM_LINGER_MS = 10 * 60_000;
/** passate queste parole non si comincia un'altra frase: un modello piccolo non sa stare corto (Claude ne ha di più) */
const SAY_WORDS = 14;
const CLAUDE_WORDS = 30;
const count = (t: string) => t.split(/\s+/).filter(Boolean).length;

// ------------------------------------------------------------------ pezzi puri (hub/voice.test.ts)

export type Seg = { start: number; end: number; text: string };

/** Il testo di un turno: i pezzi definitivi più l'ultimo provvisorio, solo quelli detti dopo l'inizio del turno. */
export class TurnText {
  finals: Seg[] = [];
  vol: Seg | null = null;
  constructor(readonly from: number) {}
  add(kind: "partial" | "final", s: Seg): boolean {
    if (s.end <= this.from + 0.05) return false; // detto prima: il turno di prima, o l'eco della risposta
    if (kind === "final") {
      this.finals.push(s);
      if (this.vol && this.vol.start < s.end) this.vol = null;
    } else this.vol = s;
    return true;
  }
  get text(): string {
    return [...this.finals.map((f) => f.text), this.vol?.text ?? ""].join(" ").replace(/\s+/g, " ").trim();
  }
}

/**
 * C'è voce in questo pezzo? Energia per finestre da 20 ms contro il rumore di fondo, che si adatta da solo (scende
 * subito, sale piano). Due finestre di fila per cominciare, così un colpo sul tavolo non conta.
 */
export class Vad {
  floor = -70;
  private run = 0;
  /** secondi di voce e se l'ultima finestra aveva voce, per un pezzo di PCM 16 bit a 16 kHz */
  push(pcm: Int16Array): { voiced: number; last: boolean } {
    let voiced = 0;
    let last = false;
    for (let i = 0; i + 320 <= pcm.length; i += 320) {
      let sum = 0;
      for (let j = i; j < i + 320; j++) sum += pcm[j] * pcm[j];
      const db = 20 * Math.log10(Math.sqrt(sum / 320) / 32768 + 1e-9);
      if (db < this.floor) this.floor = Math.max(-90, db);
      else this.floor += (db - this.floor) * 0.003;
      const loud = db > Math.max(this.floor + 12, -50);
      this.run = loud ? this.run + 1 : 0;
      last = this.run >= 2;
      if (last) voiced += 0.02;
    }
    return { voiced, last };
  }
}

const OPEN_END =
  /(^|\s)(e|ed|ma|che|perché|perche|quindi|poi|cioè|cioe|tipo|allora|o|oppure|di|del|della|dei|a|al|alla|da|dal|in|nel|con|per|su|tra|fra|il|lo|la|i|gli|le|un|uno|una|mi|ti|si|se|come|quando|dove|anche|però|pero|mentre|ehm|uhm|eh|cosa|sono|è|vorrei|voglio)$/i;
/** Quanto silenzio vuol dire "ho finito": di più se l'ultima parola lascia la frase aperta. */
export const endSilence = (text: string) => (OPEN_END.test(text.trim().replace(/[.,!?…;:]+$/, "")) ? 1.4 : 0.7);

/** Spezza il testo che arriva a pezzi in frasi da leggere una alla volta. */
export class Sentences {
  private buf = "";
  private first = true;
  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    for (;;) {
      // il primo pezzo può finire a una virgola ("Bella pensata, …"): la voce parte prima
      // i due punti no: stanno nei titoli degli agenti («Cell: errori…»)
      const m = this.buf.match(this.first ? /^([\s\S]{12,}?[,.!?…])\s+|^([\s\S]*?[.!?…])\s+/ : /^([\s\S]*?[.!?…])\s+/);
      // una frase lunghissima senza punti si spezza alla virgola, per non aspettare troppo la prima parola
      const c = !m && this.buf.length > 160 ? this.buf.match(/^([\s\S]{60,}?,)\s+/) : null;
      const cut = m ?? c;
      if (!cut) break;
      const s = clean(cut[1] ?? cut[2]);
      this.first = false;
      this.buf = this.buf.slice(cut[0].length);
      if (s) out.push(s);
    }
    return out;
  }
  flush(): string[] {
    const s = clean(this.buf);
    this.buf = "";
    return s ? [s] : [];
  }
}
const clean = (s: string) =>
  s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|()]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();

const STOP = new Set("il lo la gli le un uno una di del della dei delle da dal in nel con per su tra fra che chi come quello quella quelli agente agenti progetto sessione mio mia miei".split(" "));
export const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w));

/** Lo stato di un agente in poche parole, come lo direbbe una persona. */
export function stateWord(s: Session): string {
  if (s.indicator === "approval") return "aspetta un tuo permesso";
  if (s.indicator === "question") return "ti ha fatto una domanda";
  if (s.needsYou) return "ti aspetta";
  if (s.indicator === "failed") return `è bloccato (${(s.problem ?? "errore").toLowerCase()})`;
  if (s.indicator === "working") return "è al lavoro";
  if (s.indicator === "background") return "lavora in sottofondo";
  if (s.done || s.indicator === "attention") return "ha finito";
  return s.isSleeping ? "dorme" : "è fermo";
}
const isActive = (s: Session) => !["dorme", "è fermo"].includes(stateWord(s));
const urgency = (s: Session) => (s.needsYou || s.indicator === "approval" || s.indicator === "question" ? 0 : s.indicator === "failed" ? 1 : s.indicator === "working" || s.indicator === "background" ? 2 : 3);
const agentsOf = (inv: Inventory) => inv.sessions.filter((s) => s.agent && s.kind !== "terminal");
const projectName = (inv: Inventory, id: string) => inv.projects.find((p) => p.id === id)?.name ?? "senza progetto";

/** Quello che il modello sa a ogni frase: lo schermo e gli agenti attivi (gli altri solo contati). */
export function snapshot(inv: Inventory | null, screen: string): string {
  return inv ? `${screenLine(screen)}\n${agentLines(inv)}` : screenLine(screen);
}
const screenLine = (screen: string) => `[Sullo schermo: ${screen}]`;
function agentLines(inv: Inventory): string {
  const all = agentsOf(inv);
  const live = all.filter(isActive).sort((a, b) => urgency(a) - urgency(b)).slice(0, 8);
  const lines = live.map((s) => `- ${s.title}: ${stateWord(s)}${s.note ? ` («${s.note.replace(/\s+/g, " ").slice(0, 90)}»)` : ""}; progetto ${projectName(inv, s.projectId)}`);
  const rest = all.length - live.length;
  return `[Agenti attivi: ${live.length ? `\n${lines.join("\n")}` : "nessuno"}${rest ? `\n(altri ${rest} fermi o addormentati)` : ""}]`;
}

/** L'agente di cui parli, dal nome o dal progetto ("quello di Cell", "il simulatore del kart"). */
export function findAgent(inv: Inventory | null, q: string | undefined): Session | null {
  if (!inv || !q) return null;
  const all = agentsOf(inv);
  const exact = all.find((s) => s.id === q);
  if (exact) return exact;
  const qw = words(q);
  if (!qw.length) return null;
  let best: Session | null = null;
  let score = 0;
  for (const s of all) {
    const sw = words(`${s.title} ${projectName(inv, s.projectId)}`);
    let sc = qw.filter((w) => sw.some((x) => x === w || (w.length > 3 && x.length > 3 && (x.startsWith(w) || w.startsWith(x))))).length;
    if (!sc) continue;
    sc += isActive(s) ? 0.5 : 0;
    if (sc > score) [best, score] = [s, sc];
  }
  return best;
}

/** Quello che senti mentre lui parla è la sua voce rientrata nel microfono? */
export function isEcho(heard: string, spoken: string): boolean {
  const h = words(heard);
  if (!h.length) return true;
  const s = new Set(words(spoken));
  return h.filter((w) => s.has(w)).length / h.length >= 0.6;
}

// ------------------------------------------------------------------ dove andare

export type Section = "home" | "agents" | "deck" | "music" | "today";
/** Un posto dell'app: una sezione della Plancia (con l'agente in evidenza o la pagina dei Tasti) o una schermata. */
export type Target =
  | { kind: "plancia"; section: Section; agent: Session | null; page: { id: string; name: string } | null; perf?: boolean }
  | { kind: "view"; view: Record<string, string>; label: string; agent: Session | null };

/** i posti che il modello può chiedere (mostra, «dove») */
export const PLACES = ["home", "agenti", "tasti", "musica", "oggi", "prestazioni", "chat", "sessioni", "progetto", "file", "modifiche", "server", "trova", "impostazioni", "aspetto", "dispositivi", "app aperte", "agenda", "diario"];
const PLANCIA: Record<string, Section> = { home: "home", agenti: "agents", tasti: "deck", musica: "music", oggi: "today" };
const SECTION_NAME: Record<string, string> = { agents: "agenti", home: "home", today: "oggi", music: "musica", deck: "tasti" };
/** i widget che fanno vedere come sta il Mac */
const PERF = new Set(["mac", "gauge", "chart", "procs", "disk"]);
const pageName = (p: Page) => p.name.replace(/[^\p{L}\p{N} ]/gu, "").trim() || p.name;

/** La pagina dei Tasti di cui parli, dal nome («la pagina dev», «focus»). */
export function findPage(deck: Deck | null, q: string): Page | null {
  const qw = words(q);
  if (!deck || !qw.length) return null;
  return deck.pages.find((p) => words(pageName(p)).some((w) => qw.includes(w))) ?? null;
}

/** La pagina dei Tasti con più widget del Mac (CPU, memoria, grafici): è quella delle prestazioni. */
export function perfPage(deck: Deck | null): Page | null {
  let best: Page | null = null;
  let most = 0;
  for (const p of deck?.pages ?? []) {
    const n = p.items.filter((i) => i.kind === "widget" && PERF.has((i as Widget).widget)).length;
    if (n > most) [best, most] = [p, n];
  }
  return best;
}

/** Il progetto di cui parli, dal nome. */
export function findProject(inv: Inventory | null, q: string): Project | null {
  const qw = words(q);
  if (!inv || !qw.length) return null;
  let best: Project | null = null;
  let score = 0;
  for (const p of inv.projects) {
    if (p.builtIn) continue;
    const pw = words(p.name.replace(/[-_.]/g, " "));
    const sc = qw.filter((w) => pw.some((x) => x === w || (w.length > 3 && (x.startsWith(w) || w.startsWith(x))))).length / Math.max(pw.length, 1);
    if (sc > score) [best, score] = [p, sc];
  }
  return best;
}

/** «domani», «ieri», 2026-12-20 → AAAA-MM-GG; niente se non è una data. */
export function dayOf(q: string, now = new Date()): string | undefined {
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.trim())) return q.trim();
  const t = q.toLowerCase();
  const off = /dopodomani/.test(t) ? 2 : /domani/.test(t) ? 1 : /ieri/.test(t) ? -1 : /oggi/.test(t) ? 0 : null;
  if (off === null) return undefined;
  const d = new Date(now);
  d.setDate(d.getDate() + off);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Il posto chiesto dal modello (mostra), o perché non si può. */
export function resolve(inv: Inventory | null, deck: Deck | null, a: { dove?: string; agente?: string; progetto?: string; pagina?: string; data?: string }): Target | string {
  const dove = (a.dove ?? "").toLowerCase().trim();
  const agent = a.agente ? findAgent(inv, a.agente) : null;
  if (a.agente && !agent && (dove === "chat" || dove === "agenti")) return `Nessun agente corrisponde a «${a.agente}»: chiedi quale.`;
  const project = (a.progetto ? findProject(inv, a.progetto) : null) ?? (agent ? (inv?.projects.find((p) => p.id === agent.projectId) ?? null) : null);
  const view = (v: Record<string, string>, label: string): Target => ({ kind: "view", view: v, label, agent });
  const needProject = (name: string, what: string) => (project ? view({ name, projectId: project.id }, `${what} di ${project.name}`) : `Di quale progetto? ${a.progetto ? `Nessuno si chiama «${a.progetto}».` : ""}`.trim());
  switch (dove) {
    case "chat":
      return agent ? view({ name: "session", id: agent.id }, `la chat di «${agent.title}»`) : "Di quale agente?";
    case "prestazioni": {
      const p = perfPage(deck);
      return { kind: "plancia", section: p ? "deck" : "home", agent: null, page: p ? { id: p.id, name: pageName(p) } : null, perf: true };
    }
    case "tasti": {
      const p = findPage(deck, a.pagina ?? "");
      return { kind: "plancia", section: "deck", agent: null, page: p ? { id: p.id, name: pageName(p) } : null };
    }
    case "sessioni":
      return view({ name: "sessions" }, "l'elenco delle sessioni");
    case "progetto":
      return needProject("project", "il progetto");
    case "file":
      return needProject("files", "i file");
    case "modifiche":
      return needProject("changes", "le modifiche");
    case "server":
      return project ? view({ name: "ports", projectId: project.id }, `i server di ${project.name}`) : view({ name: "ports" }, "i server accesi sul Mac");
    case "trova":
      return view({ name: "find" }, "la ricerca nei prompt");
    case "impostazioni":
      return view({ name: "settings" }, "le impostazioni");
    case "aspetto":
      return view({ name: "appearance" }, "l'aspetto dell'app");
    case "dispositivi":
      return view({ name: "devices" }, "i dispositivi collegati");
    case "app aperte":
      return view({ name: "recents" }, "le app aperte sul Mac");
    case "agenda":
    case "diario": {
      const date = dayOf(a.data ?? "");
      const v: Record<string, string> = { name: dove === "agenda" ? "agenda" : "diary" };
      if (date) v.date = date;
      return view(v, `${dove === "agenda" ? "l'agenda" : "il diario"}${date ? ` del ${date}` : ""}`);
    }
  }
  const section = PLANCIA[dove] ?? (agent ? "agents" : null);
  if (!section) return `Non c'è un posto che si chiama «${dove}».`;
  return { kind: "plancia", section, agent: section === "agents" ? agent : null, page: null };
}

/** Come si chiama il posto: va al modello (cosa c'è sullo schermo) e nel risultato di mostra. */
export function describe(t: Target): string {
  if (t.kind === "view") return t.label;
  if (t.page) return `la pagina «${t.page.name}» dei tasti`;
  return `la sezione ${SECTION_NAME[t.section]} della Plancia${t.agent ? `, con in evidenza «${t.agent.title}»` : ""}`;
}

const w = (alts: string) => new RegExp(`(^|[^a-zà-ú])(${alts})`, "i");
// il riconoscimento a volte sente «fan vedere», «fa vedere»: basta il verbo
const SHOW = /(^|[\s'’])(vedere|veder|vedo|mostra|mostrami|apri|aprimi|vai|portami|torna|passa|entra)(\s|[.,!?]|$)/i;
/** dal più preciso al più generico: «la pagina musica dei tasti» sono i tasti, non la musica */
const PLACE_WORDS: [RegExp, string][] = [
  [w("prestazion|cpu|processore|ram\\b|memoria|stato del mac|come sta il mac|processi"), "prestazioni"],
  [w("impostazion"), "impostazioni"],
  [w("aspetto\\b|tema\\b"), "aspetto"],
  [w("dispositiv"), "dispositivi"],
  [w("diario"), "diario"],
  [w("agenda|calendario"), "agenda"],
  [w("tasti\\b|scorciatoie|pulsanti"), "tasti"],
  [w("oggi\\b|promemoria|impegni"), "oggi"],
  [w("musica|canzone|brano|spotify"), "musica"],
  [w("server|porte\\b"), "server"],
  [w("modifiche|commit|git\\b|diff\\b"), "modifiche"],
  [w("file\\b"), "file"],
  [w("app aperte|app recenti"), "app aperte"],
  [w("sessioni|elenco|lista\\b"), "sessioni"],
  [w("trova|cerca nei prompt"), "trova"],
  [w("chat\\b|conversazione"), "chat"],
  [w("agent[ei]\\b|lavori\\b|progetti\\b|panoramica|visione generale"), "agenti"],
  [w("home\\b|inizio\\b|pagina iniziale|principale"), "home"],
];
const OVERVIEW =
  /(visione generale|panoramica|tutti gli agenti|tutti i (miei )?progetti|(agenti|progetti) in generale|in generale (gli|i miei) agenti|esci (da|dal) (questo |quel )?progetto|fuori dal progetto|non solo (questo|quello))/i;
const VERBS = new Set(
  "fammi veder vedere fai vedi mostrami mostra apri aprimi vai portami torna passa entra come stanno sta messo messi messa dimmi quale quali cosa ciao poi anche ora adesso qui pagina chat conversazione file modifiche server progetto dentro".split(" "),
);
/**
 * «Fammi vedere gli agenti», «com'è messo quello del kart», «apri le impostazioni», «come sta il Mac»: la pagina si
 * cambia appena hai finito di parlare, senza aspettare il modello. null se non chiedi di vedere qualcosa.
 */
export function showIntent(inv: Inventory | null, text: string, deck: Deck | null = null): Target | null {
  const t = text.toLowerCase();
  // la panoramica di tutti gli agenti, anche senza «fammi vedere»: «la visione generale», «esci da questo progetto»
  if (OVERVIEW.test(t)) return { kind: "plancia", section: "agents", agent: null, page: null };
  const asksState = /(com'è messo|come sta (messo|andando)|a che punto è)/i.test(t);
  const place = PLACE_WORDS.find(([re]) => re.test(t))?.[1] ?? null;
  if (!SHOW.test(t) && !asksState && place !== "prestazioni") return null;
  // le parole che restano, tolti i verbi: il nome di un agente, di un progetto o di una pagina dei Tasti
  const rest = words(t)
    .filter((x) => !VERBS.has(x) && x.length > 2)
    .join(" ");
  if (place === "tasti") {
    const r = resolve(inv, deck, { dove: "tasti", pagina: rest });
    return typeof r === "string" ? null : r;
  }
  if (place === "file" || place === "modifiche" || place === "server" || place === "progetto") {
    const r = resolve(inv, deck, { dove: place, progetto: rest, agente: rest });
    return typeof r === "string" ? null : r;
  }
  if (place === "agenda" || place === "diario") {
    const r = resolve(inv, deck, { dove: place, data: t });
    return typeof r === "string" ? null : r;
  }
  if (place && place !== "agenti" && place !== "chat") {
    const r = resolve(inv, deck, { dove: place });
    return typeof r === "string" ? null : r;
  }
  // un agente nominato: «apri la chat di Cell» porta dentro, «fammi vedere quello del kart» lo mette in evidenza
  const agent = rest ? findAgent(inv, rest) : null;
  if (agent && (place === "chat" || /(^|\s)(apri|aprimi|entra)(\s|$)/.test(t))) return { kind: "view", view: { name: "session", id: agent.id }, label: `la chat di «${agent.title}»`, agent };
  if (agent) return { kind: "plancia", section: "agents", agent, page: null };
  return place === "agenti" ? { kind: "plancia", section: "agents", agent: null, page: null } : null;
}

/**
 * Dopo averti portato in un posto c'è altro da dire? Sì se chiedi qualcosa («come stanno», «chi aspetta», «come sta il
 * Mac»); no se volevi solo andarci («apri le impostazioni»): allora basta «Ecco.», senza chiedere al modello.
 */
export function needsAnswer(text: string, t: Target): boolean {
  if (t.kind === "plancia" && t.perf) return true;
  return /(\?|dimmi|quale|quali|chi\b|cosa|come|quanto|quanti|perché|quando|stato|messi|messo|stanno|e poi|anche|spiega|leggi)/i.test(text);
}

/** Quello che si fa sul Mac senza tasto: musica, volume, schermo. null se non è uno di questi. */
export function macAction(q: string): Action | null {
  const t = q.toLowerCase();
  if (/(pausa|play|riprendi|fai partire|ferma la musica|metti su la musica)/.test(t)) return { type: "media", what: "toggle" };
  if (/(prossim|successiv|avanti|salta)/.test(t)) return { type: "media", what: "next" };
  if (/(precedente|indietro|quella di prima)/.test(t)) return { type: "media", what: "previous" };
  if (/(alza|volume su|più forte|volume più)/.test(t)) return { type: "volume", what: "up" };
  if (/(abbassa|volume giù|più piano|volume meno)/.test(t)) return { type: "volume", what: "down" };
  if (/(muto|togli l'audio|silenzia)/.test(t)) return { type: "volume", what: "mute" };
  if (/(spegni (lo )?schermo|schermo spento)/.test(t)) return { type: "system", what: "displaySleep" };
  if (/(blocca il mac|blocca lo schermo)/.test(t)) return { type: "system", what: "lock" };
  if (/(luminosità su|più luminoso|alza la luminosità)/.test(t)) return { type: "brightness", what: "up" };
  if (/(luminosità giù|meno luminoso|abbassa la luminosità)/.test(t)) return { type: "brightness", what: "down" };
  return null;
}

/** Il tasto dei Tasti di cui parli, dal nome scritto sopra («Docker», «Spegni schermo»). */
export function findKey(deck: Deck | null, q: string): { page: Page; key: Key } | null {
  const qw = words(q).filter((x) => !["apri", "premi", "tasto", "mac", "sul", "metti", "fai", "avvia", "lancia"].includes(x));
  if (!deck || !qw.length) return null;
  let best: { page: Page; key: Key } | null = null;
  let score = 0;
  for (const page of deck.pages)
    for (const i of page.items) {
      if (i.kind === "widget" || !(i as Key).label) continue;
      const kw = words((i as Key).label);
      const sc = kw.length ? kw.filter((x) => qw.includes(x)).length / kw.length : 0;
      if (sc > score) [best, score] = [{ page, key: i as Key }, sc];
    }
  // almeno metà delle parole del tasto: «apri Docker» sì, «apri qualcosa» no
  return score >= 0.5 ? best : null;
}

/** «Fermati», «basta», «no aspetta un attimo»: solo questo, senza altro da chiedere. */
export function isStop(t: string): boolean {
  const l = t.toLowerCase();
  if (!/(fermati|fermo|ferma|basta|stop|zitt|silenzio|aspetta|un attimo|un secondo|lascia (stare|perdere)|smettila|va bene così|ok così|ho capito)/.test(l)) return false;
  const rest = l.replace(/(fermati|fermo|ferma|basta|stop|stai|zitt[oa]|silenzio|aspetta|un attimo|un secondo|lascia|stare|perdere|smettila|va bene|così|ok|okay|ho capito|no|dai|ehi|allora|senti|scusa|grazie|cell|un po'|adesso|ora|per favore|ti prego|attimo)/g, " ");
  return words(rest).length === 0;
}

/** «No», «aspetta», «annulla»: il messaggio che sta per partire per un agente non parte. */
export const cancels = (t: string) => isStop(t) || /(^|[^a-zà-ú])(no|non|annulla|aspetta|fermo|cambia|lascia)([^a-zà-ú]|$)/i.test(t);

/** Gli argomenti di mostra che porterebbero in quel posto (per il mostra già fatto da showIntent). */
function argsOf(t: Target): Record<string, string> {
  if (t.kind === "plancia") {
    if (t.perf) return { dove: "prestazioni" };
    return { dove: Object.keys(PLANCIA).find((k) => PLANCIA[k] === t.section) ?? "home", ...(t.agent ? { agente: t.agent.title } : {}), ...(t.page ? { pagina: t.page.name } : {}) };
  }
  const name: Record<string, string> = { session: "chat", sessions: "sessioni", project: "progetto", files: "file", changes: "modifiche", ports: "server", find: "trova", settings: "impostazioni", appearance: "aspetto", devices: "dispositivi", recents: "app aperte", agenda: "agenda", diary: "diario" };
  return { dove: name[t.view.name] ?? t.view.name, ...(t.agent ? { agente: t.agent.title } : {}), ...(t.view.date ? { data: t.view.date } : {}) };
}

const gb = (b: number) => `${Math.round(b / 1e9)} GB`;
/** CPU, memoria, disco e batteria in una riga, per il modello. */
export function macLine(m: MacStats | null): string {
  if (!m) return "Lo stato del Mac non è disponibile.";
  const parts: string[] = [];
  if (m.cpu != null) parts.push(`CPU al ${Math.round(m.cpu)}%`);
  if (m.mem) parts.push(`memoria al ${Math.round((m.mem.used / m.mem.total) * 100)}% (${gb(m.mem.used)} su ${gb(m.mem.total)})`);
  if (m.disk) parts.push(`disco al ${Math.round((m.disk.used / m.disk.total) * 100)}% (liberi ${gb(m.disk.total - m.disk.used)})`);
  if (m.battery) parts.push(`batteria al ${m.battery.percent}%${m.battery.charging ? " in carica" : ""}`);
  return parts.length ? `${parts.join(", ")}.` : "Lo stato del Mac non è disponibile.";
}

/**
 * Il messaggio dettato per un agente, con le tue parole: quello dopo la virgola o i due punti che seguono «scrivi a…»
 * («scrivi all'agente del kart: aggiungi un test»). Il modello piccolo, se lo riscrive lui, ci aggiunge del suo.
 * null se non c'è un punto chiaro da cui comincia (allora vale il testo del modello).
 */
export function dictated(t: string): string | null {
  const m = t.match(/(?:^|[\s,.])(?:scrivi|scrivigli|manda|mandagli|di'|dì|digli|dici|chiedi|chiedigli|passa)\b[^,:]*?[,:]\s*(.+)$/i);
  if (!m) return null;
  const msg = m[1]
    .replace(/[,.]?\s*(e\s+)?(poi\s+)?(vedi|senti|fammi sapere|dimmi)\s+(che|cosa)\s+(ti\s+)?(dice|risponde|ti dice)\b.*$/i, "")
    .trim();
  return words(msg).length >= 2 ? msg[0].toUpperCase() + msg.slice(1) : null;
}

/**
 * Hai chiesto di mandare qualcosa a un agente? «scrivi all'agente del kart…», «chiedigli…», «manda questo prompt a…».
 * Senza, Parla non manda niente: un messaggio partito per sbaglio arriva davvero all'agente.
 */
export const asksToSend = (t: string) =>
  /((^|[\s,.])(scrivi|manda|invia|inoltra|di'|dì|dici|chiedi|domanda|passa|riferisci)\s+(a|ad|al|allo|alla|all'|ai|agli|alle)\b|(^|[\s,.])(scrivigli|scrivile|mandagli|mandale|digli|dille|chiedigli|chiedile|domandagli)\b|(questo|il|un|quel) (prompt|messaggio)\b)/i.test(
    t.replace(/[’]/g, "'"),
  );

/** Una frase d'apertura che non dice niente («Ecco, un'idea interessante!», «Certo!», «Ottima domanda.») */
export function preamble(s: string): boolean {
  if (/^(che|cosa) ne (penso|dico)\?$/i.test(s.trim())) return true;
  return s.trim().split(/\s+/).length <= 4 && /^(ecco|certo|ok|okay|perfetto|ottim[oa]|bell[oa]|interessante|fantastico|capito|va bene|sì|si|allora|dunque)\b[^.!?]*[.!]$/i.test(s.trim());
}

/** Quello che hai detto in questo turno, senza le note che Cell ci aggiunge per il modello */
const asked = (g: { user?: { content: string } | null }) =>
  (g.user?.content ?? "").replace(/^\[[\s\S]*?\]\n\n/, "").replace(/\n\n\[[\s\S]*$/, "");

/** Un nome corto per dirlo a voce: «Cell: errori agenti e installazione» → «Cell». */
export const shortName = (title: string) => (title.split(/[:—–(]/)[0].trim().split(/\s+/).slice(0, 4).join(" ") || title);

export type Watch = { id: string; title: string; since: number; started: boolean };
/** L'agente a cui hai scritto ha finito? Ha lavorato e ora no, o ti chiede qualcosa; se in 30 s non parte, si guarda lo stesso. */
export function watchDone(w: Watch, s: Session, now = Date.now()): boolean {
  if (s.indicator === "approval" || s.indicator === "question") return true;
  if (["working", "background"].includes(s.indicator ?? "")) {
    w.started = true;
    return false;
  }
  return w.started || now - w.since >= 30_000;
}

/** Cosa ha risposto l'agente dopo il tuo messaggio, pronto da far riassumere al modello; null se non c'è niente. */
export function replyNews(doc: Pick<ChatDoc, "items" | "pending">, s: Session, since: number): string | null {
  const ms = (t: number | null) => (t == null ? 0 : t < 1e12 ? t * 1000 : t);
  const replies = doc.items.filter((i) => i.kind === "assistant" && ms(i.at) >= since - 2000).map((i) => (i as { text: string }).text);
  const text = replies.slice(-2).join("\n\n").replace(/\s+/g, " ").slice(-1500);
  const p = doc.pending;
  const ask = p?.kind === "question" ? p.questions.map((q) => q.question).join(" ") : p?.kind === "approval" ? `chiede il permesso per ${p.tool}` : s.indicator === "question" || s.indicator === "approval" ? (s.note ?? "") : "";
  if (!text && !ask) return null;
  return `[Cell: «${s.title}» ha risposto]\n${text || "(nessun testo)"}${ask ? `\n[Ti chiede: ${ask.slice(0, 300)}]` : ""}\n\n(Di' all'utente in una frase cosa ha detto «${shortName(s.title)}», cominciando dal suo nome. Non leggere tutto.)`;
}

/**
 * Le liste di agenti delle battute finite si tolgono: erano vere allora, e restando lì il modello le tira fuori anche
 * quando si parla d'altro. Il modello le rilegge mentre parli (warm), quindi riscrivere la storia non costa attesa.
 */
export function forget(history: Msg[]): Msg[] {
  return history.map((m) => {
    if (m.role === "user") return { ...m, content: m.content.replace(/\n\n\[Agenti attivi:[\s\S]*$/, "") };
    if (m.role === "tool") return { ...m, content: m.content.replace(/\n\[Agenti attivi:[\s\S]*$/, "") };
    return m;
  });
}

/**
 * La frase parla degli agenti? Solo allora il modello riceve la lista: se la vede sempre, un modello piccolo la tira
 * dentro anche quando si parla d'altro («l'agente del kart potrebbe aiutarti con l'app»).
 */
export const aboutAgents = (t: string) => /(agent|session|claude|codex|aspett|lavor|stann|ferm[aoi]|dorm|finit|bloccat|progett|domand|permess|terminal)/i.test(t);

/** Quando chiedi esplicitamente di pensarci, la domanda va a Claude senza passare dal modello piccolo. */
export const wantsClaude = (t: string) =>
  /(^|\s)(pensaci( bene| su)?|ragionaci( su| bene)?|riflettici|chiedi(lo)? a claude|chiedilo a claude|senti claude|fammi un piano|fai un piano|fammi una strategia|analizza(mi)?)([\s,.!?]|$)/i.test(t);


/**
 * Una chiacchierata («ho un'idea…, che ne pensi?»): la risposta la dà il modello piccolo, in una frase, anche se lui
 * vorrebbe passarla a Claude. Claude serve quando chiedi di pensarci, un piano, del codice, un'analisi.
 */
export const chitChat = (t: string) =>
  !wantsClaude(t) &&
  /(che ne pensi|cosa ne pensi|che ne dici|cosa ne dici|secondo te|ti piace|ho un'idea|ho avuto un'idea|bella idea)/i.test(t) &&
  !/(piano|strategia|codice|analisi|analizz|confront|spiega|architettura|progetta|come (lo )?faccio|passi)/i.test(t);

// ------------------------------------------------------------------ il modello

export const SYSTEM = `Sei la voce di Cell, l'app con cui l'utente comanda dal tablet il suo Mac e i suoi agenti Claude Code. Parlate a voce, in italiano.

Come parli:
- Una frase sola, corta: al massimo quindici parole. Due frasi solo se servono davvero. Niente elenchi, markdown, parentesi o emoji.
- Mai premesse, mai ripetere la richiesta, mai dire cosa stai per fare: fallo e di' il risultato.
- Se l'utente ti interrompe o cambia discorso, non scusarti e non dire che ti fermi: rispondi solo alla cosa nuova.
- Nel brainstorming reagisci all'idea e aggiungi un solo spunto tuo.
- Le idee dell'utente parlano del mondo, non degli agenti: non proporre di usare agenti, Cell o Ghostex, a meno che non lo chieda.
- È una trascrizione automatica: interpreta il senso. Se proprio non capisci, chiedi di ripetere.
- Non inventare lo stato degli agenti o del Mac: usa solo quello che trovi tra parentesi quadre o negli strumenti.
- Di un agente di' solo il nome. Parla degli agenti solo se l'utente ne parla.

Strumenti:
- mostra: ogni volta che vuole vedere, aprire o andare da qualche parte nell'app. «fammi vedere gli agenti», «tutti i progetti», «la visione generale» → dove=agenti (la panoramica di tutti, non la home); «com'è messo quello del kart?» → dove=agenti, agente=kart; «apri la chat di Cell» → dove=chat, agente=Cell; «come sta il Mac?» → dove=prestazioni; «apri la pagina dev dei tasti» → dove=tasti, pagina=dev; «i file di cell-agent» → dove=file, progetto=cell-agent; «cosa ho domani?» → dove=agenda, data=domani; «torna alla home» → dove=home.
- stato_agenti: solo se le righe tra parentesi quadre non bastano.
- stato_mac: CPU, memoria, disco e batteria del Mac.
- tasto: per fare qualcosa sul Mac: musica (pausa, avanti, indietro), volume, aprire un'app, spegnere lo schermo, o un tasto della Plancia per nome.
- scrivi_ad_agente: solo quando chiede esplicitamente di mandare, scrivere, dire o chiedere qualcosa a un agente. Il testo sono le sue parole, sistemate dagli errori di trascrizione: non aggiungere niente di tuo. Cell apre la chat, lo scrive e lo manda; quando l'agente risponde, te lo fa sapere.
- chiedi_a_claude: quando chiede di pensarci bene, ragionare, fare un piano, una strategia, un'analisi o del codice, o dice «chiedi a Claude». Per una chiacchierata, un'idea o un «che ne pensi?» rispondi tu, senza Claude.
- Dopo mostra non dire che l'hai aperta, l'utente lo vede: rispondi al resto della domanda o di' la cosa da notare, in una frase.
- Quando usi uno strumento non scrivere niente prima.

Ogni messaggio comincia con cosa c'è sullo schermo, tra parentesi quadre.`;

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "mostra",
      description: "Porta lo schermo dell'utente in un posto dell'app.",
      parameters: {
        type: "object",
        properties: {
          dove: {
            type: "string",
            enum: PLACES,
            description:
              "home; agenti: gli agenti per progetto; tasti: le pagine di scorciatoie e widget; musica; oggi: il programma di oggi; prestazioni: CPU, memoria e grafici del Mac; chat: la conversazione con un agente; sessioni: l'elenco; progetto, file, modifiche (git), server: di un progetto; trova: cerca nei prompt; impostazioni; aspetto; dispositivi; app aperte sul Mac; agenda; diario",
          },
          agente: { type: "string", description: "nome, argomento o progetto dell'agente, se ne ha nominato uno" },
          progetto: { type: "string", description: "nome del progetto, per progetto, file, modifiche e server" },
          pagina: { type: "string", description: "nome della pagina dei tasti" },
          data: { type: "string", description: "per agenda e diario: oggi, domani, ieri o AAAA-MM-GG" },
        },
        required: ["dove"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "stato_agenti",
      description: "Lo stato dettagliato degli agenti, compresi quelli fermi, eventualmente di un solo progetto.",
      parameters: { type: "object", properties: { progetto: { type: "string", description: "nome del progetto, se l'ha detto" } } },
    },
  },
  {
    type: "function",
    function: { name: "stato_mac", description: "CPU, memoria, disco e batteria del Mac in questo momento.", parameters: { type: "object", properties: {} } },
  },
  {
    type: "function",
    function: {
      name: "tasto",
      description: "Fa una cosa sul Mac: musica, volume, schermo, aprire un'app o premere un tasto della Plancia.",
      parameters: { type: "object", properties: { cosa: { type: "string", description: "quello che ha chiesto, per esempio «pausa», «volume su», «apri WhatsApp», «spegni lo schermo»" } }, required: ["cosa"] },
    },
  },
  {
    type: "function",
    function: {
      name: "scrivi_ad_agente",
      description: "Scrive un messaggio a un agente Claude Code nella sua chat e lo manda.",
      parameters: {
        type: "object",
        properties: {
          agente: { type: "string", description: "nome, argomento o progetto dell'agente" },
          testo: { type: "string", description: "il messaggio con le parole dell'utente, senza aggiungere niente" },
        },
        required: ["agente", "testo"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "chiedi_a_claude",
      description: "Passa la domanda a Claude, un modello molto più capace: per piani, scelte, codice, analisi, o quando non sai.",
      parameters: { type: "object", properties: { domanda: { type: "string", description: "la domanda completa, con il contesto che serve" } }, required: ["domanda"] },
    },
  },
];

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type Msg = { role: "system" | "user" | "assistant" | "tool"; content: string; tool_calls?: ToolCall[]; tool_call_id?: string };
type Ev = { content?: string; tool?: ToolCall; toolStart?: string; finish?: string };

const counted = (m: Msg) => m.role === "user" || (m.role === "assistant" && !m.tool_calls?.length);

/**
 * Il modello rifiuta (errore 500) una conversazione in cui due domande, o due risposte, stanno una dopo l'altra:
 * strumenti e risultati a parte, si alterna sempre domanda e risposta. Succede quando un turno resta a metà (lo
 * interrompi, si ferma, va in errore). Qui si rimette in fila prima di ogni richiesta: fra due domande va un «Ok.»,
 * due risposte di fila diventano una, una risposta prima di ogni domanda si toglie.
 */
export function alternate(msgs: Msg[]): Msg[] {
  const out: Msg[] = [];
  let user = true; // la prossima che conta deve essere una domanda
  let lastAnswer = -1;
  for (const m of msgs) {
    if (m.role === "system" || !counted(m)) {
      out.push(m);
      continue;
    }
    if (m.role === "user") {
      if (!user) out.push({ role: "assistant", content: "Ok." });
      out.push(m);
      user = false;
      continue;
    }
    if (user) {
      // due risposte di fila: si uniscono; una risposta prima di ogni domanda: via
      if (lastAnswer >= 0) out[lastAnswer] = { ...out[lastAnswer], content: `${out[lastAnswer].content} ${m.content}`.trim() };
      continue;
    }
    out.push(m);
    lastAnswer = out.length - 1;
    user = true;
  }
  return out;
}

/** Il diario di Parla (~/Library/Logs/cell-voice.log): cosa ha sentito, dove è andato, cosa ha detto. Resta sul Mac. */
const VOICE_LOG = join(homedir(), "Library/Logs/cell-voice.log");
export function vlog(...parts: string[]) {
  try {
    if (existsSync(VOICE_LOG) && statSync(VOICE_LOG).size > 2_000_000) renameSync(VOICE_LOG, `${VOICE_LOG}.1`);
    appendFileSync(VOICE_LOG, `${new Date().toISOString().slice(0, 19)} ${parts.join(" ")}\n`);
  } catch {
    /* il diario non deve mai fermare la conversazione */
  }
}

export function modelFile(): string | null {
  const want = process.env.VOICE_MODEL;
  if (want) {
    const p = want.includes("/") ? want : join(MODELS_DIR, want);
    return existsSync(p) ? p : null;
  }
  for (const f of MODEL_FILES) if (existsSync(join(MODELS_DIR, f))) return join(MODELS_DIR, f);
  return null;
}

let llm: { proc: Subprocess; ready: Promise<void>; model: string } | null = null;
let llmUsers = 0;
let llmStop: ReturnType<typeof setTimeout> | undefined;
const LLM = `http://127.0.0.1:${LLM_PORT}`;

/** Accende llama-server se serve e aspetta che risponda; la prima richiesta mette in cache istruzioni e strumenti. */
async function useLlm(): Promise<string> {
  llmUsers++;
  clearTimeout(llmStop);
  if (llm) {
    await llm.ready;
    return llm.model;
  }
  const model = modelFile();
  if (!model) throw new Error("sul Mac manca il modello per parlare: cell install");
  // un llama-server rimasto da un hub di prima (riavviato senza chiuderlo) tiene la porta: si chiude
  if (await fetch(`${LLM}/health`).then((r) => r.ok, () => false)) {
    const pids = Bun.spawnSync(["/usr/sbin/lsof", "-tiTCP:" + LLM_PORT, "-sTCP:LISTEN"]).stdout.toString().trim().split("\n").filter(Boolean);
    for (const pid of pids) {
      const cmd = Bun.spawnSync(["/bin/ps", "-o", "comm=", "-p", pid]).stdout.toString();
      if (cmd.includes("llama-server")) process.kill(Number(pid));
    }
    await Bun.sleep(500);
  }
  const bin = Bun.which("llama-server") ?? ["/opt/homebrew/bin/llama-server", "/usr/local/bin/llama-server"].find(existsSync);
  if (!bin) throw new Error("sul Mac manca llama.cpp: cell install");
  const proc = Bun.spawn(
    [bin, "-m", model, "--host", "127.0.0.1", "--port", String(LLM_PORT), "--jinja", "-c", "8192", "-np", "1", "-fa", "on", "--reasoning", "off", "--no-webui"],
    { stdout: "ignore", stderr: Bun.file(join(homedir(), "Library/Logs/cell-voice-llm.log")) },
  );
  const name = model.split("/").pop()!.replace(/\.gguf$/, "");
  const ready = (async () => {
    const until = Date.now() + 90_000;
    while (Date.now() < until) {
      if (proc.exitCode !== null) throw new Error(`il modello non parte (uscito con ${proc.exitCode})`);
      const ok = await fetch(`${LLM}/health`).then((r) => r.ok, () => false);
      if (ok) {
        await prefill([{ role: "system", content: SYSTEM }, { role: "user", content: snapshot(null, "Plancia") }]).catch(() => {});
        return;
      }
      await Bun.sleep(300);
    }
    throw new Error("il modello ci mette troppo a partire");
  })();
  llm = { proc, ready, model: name };
  killOnExit(proc);
  proc.exited.then(() => {
    if (llm?.proc === proc) llm = null;
  });
  try {
    await ready;
  } catch (e) {
    proc.kill();
    llm = null;
    throw e;
  }
  return name;
}

let exitHooked = false;
/** Il modello si chiude con l'hub: se no resta in memoria (e sulla porta) dopo un riavvio. */
function killOnExit(proc: Subprocess) {
  if (exitHooked) return;
  exitHooked = true;
  const stop = () => llm?.proc.kill();
  process.on("exit", stop);
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(sig, () => {
      stop();
      process.exit(0);
    });
  void proc;
}

function releaseLlm() {
  llmUsers = Math.max(0, llmUsers - 1);
  if (llmUsers) return;
  clearTimeout(llmStop);
  llmStop = setTimeout(() => {
    if (!llmUsers) llm?.proc.kill();
  }, LLM_LINGER_MS);
}

/** Fa leggere al modello la conversazione fin qui senza farlo rispondere: la prossima richiesta parte da lì. */
async function prefill(messages: Msg[]): Promise<void> {
  const r = await fetch(`${LLM}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: alternate(messages), tools: TOOLS, max_tokens: 1, stream: false, cache_prompt: true }),
  });
  await r.arrayBuffer();
}

/** La risposta del modello a pezzi: testo e, alla fine, le chiamate agli strumenti. */
export async function* chat(messages: Msg[], signal: AbortSignal, maxTokens = 320): AsyncGenerator<Ev> {
  const r = await fetch(`${LLM}/v1/chat/completions`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: alternate(messages), tools: TOOLS, stream: true, max_tokens: maxTokens, temperature: 0.3, top_p: 0.9, cache_prompt: true }),
  });
  if (!r.ok || !r.body) {
    vlog("ERRORE modello", String(r.status), (await r.text()).slice(0, 400).replace(/\s+/g, " "));
    throw new Error(`il modello locale ha dato errore (${r.status})`);
  }
  const calls = new Map<number, ToolCall>();
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      let j: { choices?: { delta?: { content?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string }[] };
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      const c = j.choices?.[0];
      if (!c) continue;
      if (c.delta?.content) yield { content: c.delta.content };
      for (const tc of c.delta?.tool_calls ?? []) {
        const cur = calls.get(tc.index) ?? { id: tc.id ?? `call_${tc.index}`, type: "function" as const, function: { name: "", arguments: "" } };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) {
          const first = !cur.function.name;
          cur.function.name += tc.function.name;
          // il nome arriva subito, gli argomenti dopo: chi aspetta (Claude) può già essere annunciato
          if (first) yield { toolStart: cur.function.name };
        }
        if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
        calls.set(tc.index, cur);
      }
      if (c.finish_reason) {
        for (const tc of calls.values()) yield { tool: tc };
        yield { finish: c.finish_reason };
      }
    }
  }
}

// ------------------------------------------------------------------ Claude

const CLAUDE_SYSTEM = `Rispondi in italiano parlato: è una conversazione a voce, la tua risposta verrà letta ad alta voce. Frasi brevi e naturali, niente elenchi, titoli, markdown, codice o link. Vai dritto al punto, senza premesse: una o due frasi, non più di trenta parole.`;

/** Una domanda a Claude con l'abbonamento di Claude Code (claude -p), senza strumenti: il testo arriva a pezzi. */
async function* askClaude(question: string, context: string, signal: AbortSignal): AsyncGenerator<string> {
  const claude = Bun.which("claude") ?? [join(homedir(), ".local/bin/claude"), "/opt/homebrew/bin/claude"].find(existsSync);
  if (!claude) throw new Error("sul Mac manca Claude Code");
  const dir = join(homedir(), ".cache/cell-agent/voice");
  mkdirSync(dir, { recursive: true });
  const prompt = `${context ? `La conversazione fin qui:\n${context}\n\n` : ""}Domanda: ${question}`;
  const proc = Bun.spawn(
    [claude, "-p", "--model", CLAUDE_MODEL, "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", "", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "project", "--system-prompt", CLAUDE_SYSTEM, prompt],
    { cwd: dir, stdout: "pipe", stderr: "ignore", stdin: "ignore" },
  );
  const stop = () => proc.kill();
  signal.addEventListener("abort", stop);
  try {
    for await (const line of lines(proc.stdout)) {
      let j: { type?: string; event?: { type?: string; delta?: { type?: string; text?: string } }; is_error?: boolean; result?: string };
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      if (j.type === "stream_event" && j.event?.type === "content_block_delta" && j.event.delta?.type === "text_delta" && j.event.delta.text) yield j.event.delta.text;
      if (j.type === "result" && j.is_error) throw new Error(`Claude: ${String(j.result ?? "errore").slice(0, 160)}`);
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

async function* lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of stream) {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const l = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (l) yield l;
    }
  }
  if (buf.trim()) yield buf.trim();
}

// ------------------------------------------------------------------ helper Swift

let building: Promise<string> | null = null;
/** Compila cellvoice se manca o se il sorgente è più nuovo (swiftc, qualche secondo la prima volta). */
function helper(): Promise<string> {
  const fresh = existsSync(BIN) && statSync(BIN).mtimeMs >= statSync(SOURCE).mtimeMs;
  if (fresh) return Promise.resolve(BIN);
  return (building ??= (async () => {
    mkdirSync(BIN_DIR, { recursive: true });
    const p = Bun.spawn(["/usr/bin/swiftc", "-O", "-parse-as-library", "-o", BIN, SOURCE], { stdout: "ignore", stderr: "pipe" });
    const err = await new Response(p.stderr).text();
    if ((await p.exited) !== 0) throw new Error(`cellvoice non compila: ${err.trim().split("\n").slice(-2).join(" ").slice(0, 240)}`);
    return BIN;
  })().finally(() => (building = null)));
}

const packet = (type: string, body: Uint8Array = new Uint8Array()) => {
  const h = new Uint8Array(5 + body.length);
  h[0] = type.charCodeAt(0);
  new DataView(h.buffer).setUint32(1, body.length, true);
  h.set(body, 5);
  return h;
};

// ------------------------------------------------------------------ la conversazione

type Phase = "starting" | "listening" | "thinking" | "speaking";

/** Una risposta: finché non è "confermata" (hai davvero finito di parlare) quello che produce resta in coda. */
class Gen {
  abort = new AbortController();
  /** la domanda va dritta a Claude (wantsClaude) */
  claude = false;
  /** «Ci penso con Claude» già detto */
  announced = false;
  /** la risposta è già decisa («Ecco.» dopo un posto aperto): il modello non serve */
  fixed: string | null = null;
  /** la pagina da aprire appena si è sicuri che hai finito (showIntent) */
  show: Target | null = null;
  committed = false;
  /** messaggi fra la domanda e la risposta: il mostra già fatto da showIntent, come se l'avesse chiesto il modello */
  pre: Msg[] = [];
  queue: (() => void)[] = [];
  reply: Msg = { role: "assistant", content: "" };
  constructor(
    readonly key: string,
    readonly user: Msg | null,
    readonly depth = 0,
  ) {}
  out(f: () => void) {
    if (this.abort.signal.aborted) return;
    if (this.committed) f();
    else this.queue.push(f);
  }
}

const norm = (t: string) => words(t).join(" ");

export class VoiceSession {
  private listener: Subprocess<"pipe", "pipe", "ignore"> | null = null;
  private speaker: Subprocess<"pipe", "pipe", "ignore"> | null = null;
  private phase: Phase = "starting";
  private audioT = 0;
  private vad = new Vad();
  private lastVoice = 0;
  private voiced = 0;
  private turn = new TurnText(0);
  private snap: string | null = null;
  private finalized = false;
  private finalAt = 0;
  private gotFinal = false;
  private gen: Gen | null = null;
  private history: Msg[] = [];
  private inv: Inventory | null = null;
  private offInv: (() => void) | null = null;
  private screen = "Plancia";
  private sayId = 0;
  private lastSaid = 0;
  private lastPlayed = 0;
  private dropBelow = 0;
  private spoken = "";
  private deck: Deck | null = null;
  private mac: MacStats | null = null;
  /** il messaggio scritto nella chat di un agente, che parte fra poco se non dici «no» */
  private sending: { session: Session; text: string; timer: ReturnType<typeof setTimeout> } | null = null;
  /** l'invio fermato da un «no» sentito a metà frase: la frase, quando finisce, non riceve altra risposta */
  private unsent = false;
  /** gli agenti a cui hai scritto da qui: quando rispondono, te lo dice */
  private watches: Watch[] = [];
  /** le risposte degli agenti da riferire appena c'è silenzio */
  private news: string[] = [];
  private newsTimer: ReturnType<typeof setInterval> | undefined;
  private prefilling = false;
  private prefillAgain = false;
  private lastPrefill = "";
  private closed = false;
  private usingLlm = false;
  private turnStartedAt = 0;

  constructor(
    private send: (msg: Record<string, unknown>) => void,
    private sendAudio: (id: number, pcm: Uint8Array) => void,
  ) {}

  async start() {
    try {
      const bin = await helper();
      this.inv = await inventory().catch(() => null);
      this.offInv = onInventory((inv) => {
        this.inv = inv;
        this.checkWatches();
      });
      this.deck = await readDeck().catch(() => null);
      this.newsTimer = setInterval(() => this.tellNews(), 1000);
      this.listener = Bun.spawn([bin, "listen", LOCALE], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      this.speaker = Bun.spawn([bin, "speak", ...(process.env.VOICE_TTS_VOICE ? [process.env.VOICE_TTS_VOICE] : [])], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      void this.readListener(this.listener);
      void this.readSpeaker(this.speaker);
      // la prima frase di una voce appena aperta ci mette quasi un secondo: la si fa dire adesso, a vuoto (id 0 non arriva all'iPad)
      this.speaker.stdin.write(`${JSON.stringify({ id: 0, text: "Pronto." })}\n`);
      this.speaker.stdin.flush();
      // i nomi dei progetti e le parole dell'app: il riconoscimento li sbaglia meno
      const names = new Set(["Cell", "Ghostex", "Claude", "Plancia", "Codex"]);
      for (const p of this.inv?.projects ?? []) if (!p.builtIn) names.add(p.name);
      this.listener.stdin.write(packet("c", new TextEncoder().encode(JSON.stringify([...names].slice(0, 80)))));
      this.listener.stdin.flush();
      this.usingLlm = true;
      const model = await useLlm();
      if (this.closed) return;
      this.phase = "listening";
      this.send({ t: "ready", model });
      this.state();
    } catch (e) {
      this.send({ t: "error", error: (e as Error).message });
      this.close();
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.gen?.abort.abort();
    this.listener?.kill();
    this.speaker?.kill();
    this.offInv?.();
    clearInterval(this.newsTimer);
    if (this.sending) clearTimeout(this.sending.timer);
    if (this.usingLlm) releaseLlm();
  }

  /** Un pezzo di microfono: PCM 16 bit mono a 16 kHz. */
  audio(buf: Uint8Array) {
    if (this.closed || !this.listener || buf.length < 2) return;
    this.listener.stdin.write(packet("a", buf));
    this.listener.stdin.flush();
    const even = buf.byteOffset % 2 ? buf.slice() : buf;
    const pcm = new Int16Array(even.buffer, even.byteOffset, even.length >> 1);
    const v = this.vad.push(pcm);
    this.audioT += pcm.length / 16_000;
    if (v.voiced) {
      this.voiced += v.voiced;
      this.lastVoice = this.audioT;
      // hai ripreso a parlare: la risposta preparata non vale più
      if (v.last && this.gen && !this.gen.committed) this.drop();
    }
    this.tick();
  }

  /** Un messaggio di controllo dall'iPad. */
  control(c: { t?: string; id?: number; screen?: string }) {
    if (c.t === "screen" && typeof c.screen === "string") this.screen = c.screen.slice(0, 80);
    else if (c.t === "played" && typeof c.id === "number") {
      this.lastPlayed = Math.max(this.lastPlayed, c.id);
      this.maybeListen();
    } else if (c.t === "interrupt") this.interrupt();
  }

  private state() {
    this.send({ t: "state", phase: this.phase });
  }

  private ctl(type: string) {
    this.listener?.stdin.write(packet(type));
    this.listener?.stdin.flush();
  }

  private async readListener(p: Subprocess<"pipe", "pipe", "ignore">) {
    for await (const l of lines(p.stdout)) {
      let ev: { t: string; text?: string; start?: number; end?: number; error?: string };
      try {
        ev = JSON.parse(l);
      } catch {
        continue;
      }
      if (ev.t === "error") this.send({ t: "error", error: `riconoscimento vocale: ${ev.error}` });
      if ((ev.t === "partial" || ev.t === "final") && typeof ev.text === "string") this.heard(ev.t, { start: ev.start ?? 0, end: ev.end ?? 0, text: ev.text });
    }
    if (!this.closed) {
      this.send({ t: "error", error: "il riconoscimento vocale si è fermato" });
      this.close();
    }
  }

  private async readSpeaker(p: Subprocess<"pipe", "pipe", "ignore">) {
    let buf = new Uint8Array(0);
    for await (const chunk of p.stdout) {
      const joined = new Uint8Array(buf.length + chunk.length);
      joined.set(buf);
      joined.set(chunk, buf.length);
      buf = joined;
      while (buf.length) {
        // la riga "ready" è testo: i pacchetti cominciano sempre con "p" o "e"
        if (buf[0] === 0x7b) {
          const nl = buf.indexOf(0x0a);
          if (nl < 0) break;
          buf = buf.slice(nl + 1);
          continue;
        }
        if (buf.length < 9) break;
        const dv = new DataView(buf.buffer, buf.byteOffset, 9);
        const type = String.fromCharCode(buf[0]);
        const id = dv.getUint32(1, true);
        const len = dv.getUint32(5, true);
        if (buf.length < 9 + len) break;
        const body = buf.slice(9, 9 + len);
        buf = buf.slice(9 + len);
        if (id === 0 || id < this.dropBelow) continue;
        if (type === "p") this.sendAudio(id, body);
        else if (type === "e") this.send({ t: "said", id });
      }
    }
  }

  private heard(kind: "partial" | "final", s: Seg) {
    // testo senza voce (il riconoscimento a volte "sente" parole nel silenzio): non conta
    if (this.voiced < 0.1) return;
    if (!this.turn.add(kind, s)) return;
    if (kind === "final" && this.finalized) this.gotFinal = true;
    const text = this.turn.text;
    // «no», «aspetta» mentre il messaggio per l'agente sta per partire: si ferma subito, senza aspettare la fine
    if (this.sending && cancels(text)) {
      this.cancelSend();
      this.unsent = true;
    }
    if (this.phase === "speaking" || (this.phase === "thinking" && this.gen?.committed)) {
      this.bargeIn(text);
      return;
    }
    if (this.phase !== "listening") return;
    if (!this.snap) {
      this.snap = screenLine(this.screen);
      this.turnStartedAt = Date.now();
      // mentre parli si rileggono il Mac e i Tasti: alla fine della frase sono freschi
      void getMac().then((m) => (this.mac = m), () => {});
      void readDeck().then((d) => (this.deck = d), () => {});
    }
    this.send({ t: "heard", text, final: false });
    // la frase è cambiata mentre la risposta era già pronta: si rifà con le parole giuste
    if (this.gen && !this.gen.committed && this.gen.key !== norm(text)) this.drop();
    if (!this.gen) void this.warm(text);
    this.tick();
  }

  /** Mentre parli il modello legge già: alla fine gli restano solo le ultime parole. */
  private async warm(text: string) {
    if (!llm || this.lastPrefill === text) return;
    if (this.prefilling) {
      this.prefillAgain = true;
      return;
    }
    this.prefilling = true;
    this.lastPrefill = text;
    try {
      await prefill([{ role: "system", content: SYSTEM }, ...this.history, this.userMsg(text)]);
    } catch {
      /* solo un anticipo */
    }
    this.prefilling = false;
    if (this.prefillAgain && !this.gen && this.phase === "listening") {
      this.prefillAgain = false;
      void this.warm(this.turn.text);
    }
  }

  private userMsg(text: string): Msg {
    return { role: "user", content: `${this.snap ?? screenLine(this.screen)}\n\n${text}` };
  }

  private tick() {
    if (this.phase !== "listening") return;
    const text = this.turn.text;
    if (!text || this.voiced < 0.25) return;
    const silence = this.audioT - this.lastVoice;
    if (silence >= 0.3 && !this.finalized) {
      this.finalized = true;
      this.finalAt = this.audioT;
      this.gotFinal = false;
      this.ctl("f");
    }
    // si parte col testo definitivo (arriva circa 0,1 s dopo la richiesta): quello provvisorio è indietro di un secondo
    if (this.finalized && !this.gen && (this.gotFinal || this.audioT - this.finalAt >= 0.35)) this.begin(text);
    if (this.gen && !this.gen.committed && silence >= endSilence(text)) this.commit();
  }

  /** Comincia a rispondere, in prova: quello che esce resta in coda finché non si è sicuri che hai finito. */
  private begin(text: string) {
    vlog("sentito", JSON.stringify(text), "| schermo:", this.screen);
    // «no», «aspetta»: il messaggio che stava per partire per un agente resta nella chat, non mandato
    if (this.unsent || (this.sending && cancels(text))) {
      this.cancelSend();
      this.unsent = false;
      const rest = words(text.replace(/(no|non|annulla|aspetta|lascia|stare|perdere|mandarlo|mandare|ok|fermo|fermati|un attimo)/gi, " "));
      if (isStop(text) || !rest.length) {
        this.history.push(this.userMsg(text), { role: "assistant", content: "Ok, non lo mando." });
        this.quiet(text);
        this.say("Ok, non lo mando.");
        return;
      }
    }
    // «fermati», «basta»: si zittisce e ascolta, senza rispondere
    if (isStop(text)) return this.quiet(text);
    const show = showIntent(this.inv, text, this.deck);
    const user = this.userMsg(text);
    // la lista va in fondo: tutto quello che viene prima è già nella cache del modello
    if (this.inv && !show && aboutAgents(text)) user.content += `\n\n${agentLines(this.inv)}`;
    const g = new Gen(norm(text), user);
    g.claude = wantsClaude(text);
    g.show = show;
    // la pagina la apre già Cell: al modello si fa trovare il mostra fatto, così risponde subito al resto
    if (show && !g.claude) {
      if (!needsAnswer(text, show)) g.fixed = "Ecco.";
      const id = `mostra${Date.now() % 1e6}`;
      g.pre = [
        { role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: "mostra", arguments: JSON.stringify(argsOf(show)) } }] },
        { role: "tool", tool_call_id: id, content: this.shown(show) },
      ];
    }
    this.gen = g;
    void this.run(g, [...this.history, user, ...g.pre]);
  }

  /** Un turno che non vuole risposta: si chiude e si torna ad ascoltare. */
  private quiet(text: string) {
    this.send({ t: "heard", text, final: true, ms: Date.now() - this.turnStartedAt });
    this.turn = new TurnText(this.audioT);
    this.voiced = 0;
    this.finalized = false;
    this.snap = null;
    this.lastPrefill = "";
  }

  /** Il risultato di mostra, uguale per quello fatto da showIntent e per quello chiesto dal modello. */
  private shown(t: Target): string {
    const s = t.agent;
    if (t.kind === "view") return `Fatto: sullo schermo c'è ${t.label}.${s ? ` «${s.title}» ${stateWord(s)}.` : ""}`;
    if (s) return `Fatto. Sullo schermo c'è «${s.title}»: ${stateWord(s)}${s.note ? `. Nota: ${s.note.replace(/\s+/g, " ").slice(0, 200)}` : ""}.`;
    if (t.perf) return `Fatto: sullo schermo c'è ${t.page ? describe(t) : "la home"}, con i grafici del Mac. ${macLine(this.mac)}`;
    return `Fatto: sullo schermo c'è ${describe(t)}.${t.section === "agents" && this.inv ? `\n${agentLines(this.inv)}` : ""}`;
  }

  /** Porta lo schermo dell'iPad in un posto; `type`: il testo da scrivere nella chat che si apre. */
  private nav(t: Target, type?: string) {
    if (t.kind === "plancia") this.send({ t: "nav", to: { plancia: t.section, agent: t.agent?.id ?? null, page: t.page?.id ?? null }, section: t.section, agent: t.agent?.id ?? null });
    else this.send({ t: "nav", to: { view: t.view, type } });
    this.screen = describe(t);
    vlog("  vai", this.screen);
  }

  private drop() {
    this.gen?.abort.abort();
    this.gen = null;
    this.finalized = false;
  }

  private commit() {
    const g = this.gen!;
    g.committed = true;
    this.history.push(g.user!, ...g.pre);
    this.send({ t: "heard", text: this.turn.text, final: true, ms: Date.now() - this.turnStartedAt });
    this.phase = "thinking";
    this.state();
    if (g.show) this.nav(g.show);
    // da qui quello che senti serve solo a capire se gli parli sopra
    this.turn = new TurnText(this.audioT);
    this.voiced = 0;
    this.snap = null;
    for (const f of g.queue.splice(0)) f();
  }

  private async run(g: Gen, messages: Msg[]) {
    const sent = new Sentences();
    const calls: ToolCall[] = [];
    if (g.fixed) {
      g.reply.content = g.fixed;
      g.out(() => {
        this.say(g.fixed!);
        void this.finish(g);
      });
      return;
    }
    if (g.claude) {
      const domanda = (g.user?.content ?? "").replace(/^\[[\s\S]*?\]\n\n/, "");
      g.reply.tool_calls = [{ id: `claude_${Date.now()}`, type: "function", function: { name: "chiedi_a_claude", arguments: JSON.stringify({ domanda }) } }];
      g.out(() => void this.finish(g));
      return;
    }
    // passate SAY_WORDS parole non si comincia un'altra frase: un modello piccolo non sa stare corto
    const stop = new AbortController();
    g.abort.signal.addEventListener("abort", () => stop.abort(), { once: true });
    let said = "";
    let tooling = false;
    let enough = false;
    try {
      let cut = false;
      for await (const ev of chat([{ role: "system", content: SYSTEM }, ...messages], stop.signal, g.depth ? 110 : 120)) {
        if (ev.finish === "length") cut = true;
        if (ev.toolStart) tooling = true;
        if (ev.toolStart === "chiedi_a_claude" && !g.reply.content.trim() && !chitChat(asked(g))) {
          g.announced = true;
          g.out(() => this.say("Ci penso con Claude."));
        }
        if (ev.content) {
          g.reply.content += ev.content;
          for (const s of sent.push(ev.content)) {
            if (!tooling && count(said) >= SAY_WORDS) {
              enough = true;
              break;
            }
            // «Ecco.» serve solo quando non c'è altro da dire; le aperture vuote non si dicono mai
            if (said && /^ecco[.!]?$/i.test(s)) continue;
            if (!said && preamble(s)) continue;
            g.out(() => this.say(s));
            said += `${s} `;
          }
          if (enough) break;
        }
        if (ev.tool) calls.push(ev.tool);
      }
      if (enough) {
        stop.abort(); // llama-server smette di scrivere appena si chiude la richiesta
        g.reply.content = said.trim();
        g.out(() => void this.finish(g));
        return;
      }
      // tagliata a metà frase (troppo lunga): il pezzo che resta non si dice
      const tail = sent.flush();
      if (!cut && count(said) < SAY_WORDS) for (const s of tail) g.out(() => this.say(s));
      else if (!cut) g.reply.content = said.trim();
      else g.reply.content = g.reply.content.slice(0, g.reply.content.length - (tail[0]?.length ?? 0)).trim();
      if (calls.length) g.reply.tool_calls = calls;
      g.out(() => void this.finish(g));
    } catch (e) {
      if (g.abort.signal.aborted) return;
      // se il modello rifiuta la conversazione, si riparte puliti invece di sbagliare di nuovo alla prossima frase
      if (/modello locale/.test((e as Error).message)) this.history = [];
      g.out(() => {
        this.send({ t: "error", error: `${(e as Error).message}: ripeti pure, ho ripreso da capo` });
        this.toListening();
      });
    }
  }

  /** Risposta finita: si eseguono gli strumenti che ha chiesto e, se serve, gli si fa dire cosa ha trovato. */
  private async finish(g: Gen) {
    if (g.abort.signal.aborted) return;
    this.history.push(g.reply);
    const calls = g.reply.tool_calls ?? [];
    let again = false;
    for (const c of calls) {
      const r: { result: string; again: boolean; after?: Msg } = await this.tool(c, g).catch((e: Error) => ({ result: `Errore: ${e.message}`, again: true }));
      if (g.abort.signal.aborted) return;
      this.history.push({ role: "tool", tool_call_id: c.id, content: r.result });
      if (r.after) this.history.push(r.after);
      again ||= r.again;
    }
    if (again && g.depth < 2) {
      const next = new Gen(g.key, null, g.depth + 1);
      next.committed = true;
      this.gen = next;
      await this.run(next, this.history);
      return;
    }
    if (this.gen === g) this.gen = null;
    this.maybeListen();
  }

  private async tool(c: ToolCall, g: Gen): Promise<{ result: string; again: boolean; after?: Msg }> {
    let a: Record<string, unknown> = {};
    try {
      a = JSON.parse(c.function.arguments || "{}");
    } catch {
      /* argomenti rotti: si va avanti con quello che c'è */
    }
    vlog("  strumento", c.function.name, JSON.stringify(a).slice(0, 300));
    const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
    this.send({ t: "tool", name: c.function.name });
    switch (c.function.name) {
      case "mostra": {
        const t = resolve(this.inv, this.deck, { dove: str("dove") || str("sezione"), agente: str("agente"), progetto: str("progetto"), pagina: str("pagina"), data: str("data") });
        if (typeof t === "string") return { result: t, again: true };
        // già aperto da showIntent appena hai finito di parlare: niente secondo salto
        if (!(g.show && JSON.stringify(argsOf(g.show)) === JSON.stringify(argsOf(t)))) this.nav(t);
        if (t.kind === "plancia" && t.perf) this.mac = await getMac().catch(() => this.mac);
        // volevi solo andarci: «Ecco.» e basta, senza far parlare il modello
        const asked = [...this.history].reverse().find((m) => m.role === "user")?.content.replace(/^\[[^\]]*\]\n\n/, "") ?? "";
        if (!needsAnswer(asked, t) && !g.reply.content.trim()) {
          this.say("Ecco.");
          return { result: this.shown(t), again: false, after: { role: "assistant", content: "Ecco." } };
        }
        return { result: this.shown(t), again: true };
      }
      case "stato_mac": {
        this.mac = await getMac().catch(() => this.mac);
        return { result: macLine(this.mac), again: true };
      }
      case "tasto": {
        const q = str("cosa");
        const k = findKey(this.deck, q);
        const action = k?.key.action ?? macAction(q);
        if (!action) return { result: `Non c'è un tasto per «${q}». Dillo all'utente in poche parole.`, again: true };
        if (action.type === "page") {
          const page = this.deck?.pages.find((p) => p.id === (action as { pageId: string }).pageId);
          if (page) this.nav({ kind: "plancia", section: "deck", agent: null, page: { id: page.id, name: pageName(page) } });
          return { result: "Fatto.", again: false, after: { role: "assistant", content: "Ecco." } };
        }
        const r = await runAction(action);
        const said = r.message && r.message.length <= 40 ? r.message : "Fatto.";
        this.say(said.endsWith(".") ? said : `${said}.`);
        return { result: r.message || "Fatto.", again: false, after: { role: "assistant", content: said } };
      }
      case "stato_agenti": {
        if (!this.inv) return { result: "Lo stato degli agenti non è disponibile.", again: true };
        const inv = this.inv;
        // chi chiede lo stato vuole anche vederlo
        this.nav({ kind: "plancia", section: "agents", agent: findAgent(inv, str("progetto")), page: null });
        const q = words(str("progetto"));
        const list = agentsOf(inv)
          .filter((s) => !q.length || q.some((w) => words(projectName(inv, s.projectId)).includes(w)))
          .sort((a, b) => urgency(a) - urgency(b) || b.lastAt.localeCompare(a.lastAt))
          .slice(0, 15);
        return { result: list.length ? list.map((s) => `«${s.title}» (${projectName(inv, s.projectId)}): ${stateWord(s)}`).join("\n") : "Nessun agente.", again: true };
      }
      case "chiedi_a_claude": {
        // per una chiacchierata Claude è troppo lento e lungo: risponde il modello piccolo
        if (chitChat(asked(g))) return { result: "Niente Claude: rispondi tu, in una frase corta, con un'idea tua.", again: true };
        const q = str("domanda") || (g.user?.content ?? "");
        if (!g.reply.content.trim() && !g.announced) this.say("Ci penso con Claude.");
        const ctx = this.history
          .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim())
          .slice(-8)
          .map((m) => `${m.role === "user" ? "Utente" : "Assistente"}: ${m.content.replace(/^\[[\s\S]*?\]\n\n/, "").replace(/^\[[^\n]*\]\n/gm, "")}`)
          .join("\n");
        const sent = new Sentences();
        let answer = "";
        let said = "";
        // anche Claude, passate CLAUDE_WORDS parole, non comincia un'altra frase
        const enough = new AbortController();
        g.abort.signal.addEventListener("abort", () => enough.abort(), { once: true });
        try {
          for await (const d of askClaude(q, ctx, enough.signal)) {
            answer += d;
            for (const s of sent.push(d)) {
              if (count(said) >= CLAUDE_WORDS) enough.abort();
              if (enough.signal.aborted) break;
              this.say(s);
              said += `${s} `;
            }
            if (enough.signal.aborted) break;
          }
        } finally {
          enough.abort();
        }
        if (g.abort.signal.aborted) return { result: "", again: false };
        if (count(said) < CLAUDE_WORDS) for (const s of sent.flush()) (this.say(s), (said += `${s} `));
        answer = said.trim() || answer;
        // la risposta di Claude è già stata detta: chiude il turno come se l'avesse detta lui
        return { result: answer || "Claude non ha risposto.", again: false, after: { role: "assistant", content: answer || "Claude non ha risposto." } };
      }
      case "scrivi_ad_agente": {
        const ag = findAgent(this.inv, str("agente"));
        const asked = [...this.history].reverse().find((m) => m.role === "user")?.content.replace(/^\[[^\]]*\]\n\n/, "").replace(/\n\n\[[\s\S]*$/, "") ?? "";
        const text = dictated(asked) ?? str("testo");
        if (!asksToSend(asked)) return { result: "L'utente non ha chiesto di mandare un messaggio: non mandare niente, rispondi tu in una frase.", again: true };
        if (!ag) return { result: `Nessun agente corrisponde a «${str("agente")}»: chiedi all'utente quale.`, again: true };
        if (!text) return { result: "Manca il testo del messaggio: chiedi all'utente cosa scrivere.", again: true };
        this.startSend(ag, text);
        const line = `Lo mando a ${shortName(ag.title)}.`;
        this.say(line);
        return { result: `Scritto nella chat di «${ag.title}»: parte fra un paio di secondi, a meno che l'utente non dica no. Quando l'agente risponde, Cell te lo fa sapere.`, again: false, after: { role: "assistant", content: line } };
      }
    }
    return { result: `Strumento sconosciuto: ${c.function.name}`, again: false };
  }

  private say(text: string) {
    vlog("  dice", JSON.stringify(text));
    if (!this.speaker || this.closed) return;
    const id = ++this.sayId;
    this.lastSaid = id;
    this.spoken += ` ${text}`;
    if (this.phase !== "speaking") {
      this.phase = "speaking";
      this.state();
    }
    this.send({ t: "say", id, text });
    this.speaker.stdin.write(`${JSON.stringify({ id, text })}\n`);
    this.speaker.stdin.flush();
  }

  /** Ha finito di rispondere e l'iPad ha finito di suonare: si torna ad ascoltare. */
  private maybeListen() {
    if (this.phase === "listening" || this.closed) return;
    if (this.gen && !this.gen.abort.signal.aborted) return;
    if (this.lastPlayed < this.lastSaid) return;
    this.toListening();
  }

  private toListening() {
    this.gen = null;
    this.phase = "listening";
    this.spoken = "";
    // quello che ha sentito mentre parlava (la sua voce) si chiude e non conta
    this.ctl("f");
    this.turn = new TurnText(this.audioT + 0.2);
    this.voiced = 0;
    this.finalized = false;
    this.snap = null;
    this.lastPrefill = "";
    // la conversazione tiene le ultime battute: si taglia sempre all'inizio di una domanda
    if (this.history.length > 24) {
      let i = this.history.length - 20;
      while (i < this.history.length && this.history[i].role !== "user") i++;
      this.history = this.history.slice(i);
    }
    this.history = forget(this.history);
    // il modello vuole che dopo uno strumento venga una risposta prima della domanda nuova
    const last = this.history[this.history.length - 1];
    if (last && (last.role === "tool" || (last.role === "assistant" && last.tool_calls?.length && !last.content))) this.history.push({ role: "assistant", content: "Fatto." });
    this.state();
  }

  /** Gli parli sopra: se non è la sua voce che rientra, si ferma e ascolta. */
  private bargeIn(text: string) {
    // «fermati» basta da solo; per il resto servono almeno due parole, che non siano la sua voce rientrata
    const stop = isStop(text) || cancels(text);
    if (this.voiced < (stop ? 0.25 : 0.4) || (!stop && words(text).length < 2) || isEcho(text, this.spoken)) return;
    this.interrupt();
  }

  // ---------------------------------------------------------------- messaggi agli agenti

  /** Apre la chat dell'agente, ci scrive il testo davanti a te e lo manda fra poco: «no» o «aspetta» lo fermano. */
  private startSend(ag: Session, text: string) {
    if (this.sending) this.cancelSend();
    this.nav({ kind: "view", view: { name: "session", id: ag.id }, label: `la chat di «${ag.title}»`, agent: ag }, text);
    // il tempo che l'iPad ci mette a scriverlo (talkChannel: 18 ms a carattere, al massimo 1,5 s), più due secondi per ripensarci
    const wait = Math.min(1500, text.length * 18) + 2200;
    const timer = setTimeout(() => void this.doSend(), wait);
    this.sending = { session: ag, text, timer };
  }

  private cancelSend() {
    if (!this.sending) return;
    clearTimeout(this.sending.timer);
    this.send({ t: "unsent", id: this.sending.session.id });
    this.sending = null;
  }

  private async doSend() {
    const p = this.sending;
    if (!p || this.closed) return;
    this.sending = null;
    const s = this.inv?.sessions.find((x) => x.id === p.session.id) ?? p.session;
    const busy = ["working", "background"].includes(s.indicator ?? "");
    try {
      // VOICE_DRY_SEND=1, per le prove: fa tutto tranne mandare davvero il messaggio all'agente
      if (process.env.VOICE_DRY_SEND !== "1") await sendMessage(s.id, { text: p.text, mode: busy ? "queue" : undefined }, s.projectId);
      this.send({ t: "sent", id: s.id });
      this.watches = this.watches.filter((w) => w.id !== s.id);
      this.watches.push({ id: s.id, title: s.title, since: Date.now(), started: false });
    } catch (e) {
      this.send({ t: "unsent", id: s.id });
      this.news.push(`[Cell: il messaggio per «${s.title}» non è partito: ${(e as Error).message.slice(0, 120)}]\n\n(Dillo all'utente in una frase.)`);
    }
  }

  /** A ogni giro dell'inventario: chi ha ricevuto un messaggio da qui ha finito di lavorarci? */
  private checkWatches() {
    for (const w of [...this.watches]) {
      const s = this.inv?.sessions.find((x) => x.id === w.id);
      if (s && !watchDone(w, s)) continue;
      this.watches = this.watches.filter((x) => x !== w);
      if (s) void this.collect(w, s);
    }
  }

  /** Legge cosa ha risposto l'agente e lo mette da parte per dirlo appena c'è silenzio. */
  private async collect(w: Watch, s: Session) {
    const doc = await readChat(w.id, { limit: 30 }).catch(() => null);
    const news = doc && !this.closed ? replyNews(doc, s, w.since) : null;
    if (news) this.news.push(news);
  }

  /** Le novità degli agenti si dicono solo quando tace: mai sopra una tua frase o una sua risposta. */
  private tellNews() {
    if (!this.news.length || this.closed || this.phase !== "listening" || this.gen || this.turn.text || this.audioT - this.lastVoice < 1.2) return;
    const content = this.news.shift()!;
    const user: Msg = { role: "user", content: `${screenLine(this.screen)}\n\n${content}` };
    this.history.push(user);
    const g = new Gen("novità", user);
    g.committed = true;
    this.gen = g;
    this.phase = "thinking";
    this.state();
    void this.run(g, this.history);
  }

  private interrupt() {
    if (this.phase === "listening") return;
    this.gen?.abort.abort();
    this.gen = null;
    this.dropBelow = this.sayId + 1;
    this.lastPlayed = this.lastSaid = this.sayId;
    this.send({ t: "stop" });
    this.phase = "listening";
    this.spoken = "";
    this.finalized = false;
    this.snap = null;
    this.state();
    // il turno resta: le parole dette sopra la risposta sono l'inizio della domanda nuova
    if (this.turn.text) this.send({ t: "heard", text: this.turn.text, final: false });
  }
}

// ------------------------------------------------------------------ WebSocket

let current: { ws: ServerWebSocket<VoiceData>; session: VoiceSession } | null = null;
const sessions = new WeakMap<ServerWebSocket<VoiceData>, VoiceSession>();

export const voiceSocket = {
  open(ws: ServerWebSocket<VoiceData>) {
    // una conversazione alla volta: il modello ha un posto solo
    if (current) current.ws.close(4000, "conversazione aperta su un altro dispositivo");
    const session = new VoiceSession(
      (m) => ws.readyState === 1 && ws.send(JSON.stringify(m)),
      (id, pcm) => {
        if (ws.readyState !== 1) return;
        const f = new Uint8Array(4 + pcm.length);
        new DataView(f.buffer).setUint32(0, id, true);
        f.set(pcm, 4);
        ws.sendBinary(f);
      },
    );
    sessions.set(ws, session);
    current = { ws, session };
    void session.start();
  },
  message(ws: ServerWebSocket<VoiceData>, msg: string | Buffer) {
    const s = sessions.get(ws);
    if (!s) return;
    if (typeof msg !== "string") return s.audio(new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength));
    try {
      s.control(JSON.parse(msg));
    } catch {
      /* messaggio rotto */
    }
  },
  close(ws: ServerWebSocket<VoiceData>) {
    sessions.get(ws)?.close();
    sessions.delete(ws);
    if (current?.ws === ws) current = null;
  },
};
