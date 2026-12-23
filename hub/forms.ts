/**
 * Le domande che gli agenti scrivono dentro la risposta (Ghostex 13): un blocco ```questions, oppure una riga con un
 * link per ogni scelta ("Unisco? [Sì](ghostex-answer:Q1) [No](ghostex-answer:Q1)"). Non passano da `prompt`, come quelle
 * di AskUserQuestion: si leggono dal testo e si risponde con un messaggio <ghostex-page-answers>. Stesse regole di Ghostex
 * (gx-visual/questions.rs, gx-chat-core/transcript/inline_answers.rs e open_questions.rs), id compreso: è così che
 * la domanda risulta chiusa anche sul Mac.
 */

import { BadRequest } from "./gx.ts";

export type FormChoice = { label: string; detail: string; value: string; recommended: boolean };
export type FormQuestion = {
  /** la chiave della risposta */
  key: string;
  tag: string;
  title: string;
  detail: string;
  multiple: boolean;
  text: boolean;
  placeholder: string;
  choices: FormChoice[];
  /** le scelte già accese all'apertura: quelle consigliate dall'agente */
  picked: number[];
};
/** inline: una domanda sola, un tocco e parte */
export type Form = { id: string; title: string; inline: boolean; questions: FormQuestion[] };
export type FormAnswer = { indices?: number[]; other?: string };

const SKIPPED = "skipped";
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function fnv(bytes: Uint8Array, basis: bigint): string {
  let h = basis;
  for (const b of bytes) h = BigInt.asUintN(64, (h ^ BigInt(b)) * 0x100_0000_01b3n);
  return h.toString(16).padStart(16, "0");
}
const formId = (canonical: string) => {
  const bytes = new TextEncoder().encode(canonical);
  return fnv(bytes, 0xcbf29ce484222325n) + fnv(bytes, 0x6c62272e07bb0142n);
};

// ------------------------------------------------------------------ blocco ```questions

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const TAG = /^[A-Za-z]{1,8}-?\d{1,6}$/;

function toQuestion(o: unknown, used: Set<string>): FormQuestion | null {
  if (!isObj(o)) return null;
  let title = str(o.title ?? o.question ?? o.text);
  if (!title) return null;
  const text = str(o.type).toLowerCase() === "text";
  const raw = o.choices ?? o.options;
  const choices = (text || !Array.isArray(raw) ? [] : raw).map((c): FormChoice => {
    const label = typeof c === "string" ? c.trim() : isObj(c) ? str(c.label ?? c.title ?? c.text) : "";
    const more = isObj(c) ? c : {};
    return { label, detail: str(more.detail ?? more.description), value: str(more.value) || label, recommended: more.recommended === true };
  });
  if ((!text && !choices.length) || choices.some((c) => !c.label)) return null;
  const base = str(o.name) || title;
  let tag = str(o.tag);
  const written = tag ? null : /^([A-Z]{1,8}-?\d{1,6}):\s*(\S.*)$/s.exec(title);
  if (written) [tag, title] = [written[1], written[2]];
  if (!tag && TAG.test(str(o.id))) tag = str(o.id);
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base} (${n})`;
  used.add(key);
  const multiple = (o.multiple ?? o.multiSelect) === true;
  const advised = o.preselect === false ? [] : choices.flatMap((c, i) => (c.recommended ? [i] : []));
  return { key, tag, title, detail: str(o.detail ?? o.description), multiple, text, placeholder: str(o.placeholder), choices, picked: multiple ? advised : advised.slice(0, 1) };
}

/** null: non si legge (Ghostex stesso chiede all'agente di riscriverlo) */
function parseBlock(body: string): { form: Form | null; withdraw: string[] } | null {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return null;
  }
  const o = isObj(v) ? v : {};
  const withdraw = (Array.isArray(o.withdraw) ? o.withdraw : [o.withdraw]).map(str).filter(Boolean);
  const list = Array.isArray(v) ? v : Array.isArray(o.questions) ? o.questions : isObj(o.questions) ? [o.questions] : o.title || o.question ? [o] : [];
  const used = new Set<string>();
  const questions = list.map((q) => toQuestion(q, used));
  if (questions.some((q) => !q) || (!questions.length && !withdraw.length)) return null;
  if (!questions.length) return { form: null, withdraw };
  return { form: { id: formId(JSON.stringify(v)), title: (list[0] !== o && str(o.title)) || "Ghostex form", inline: false, questions: questions as FormQuestion[] }, withdraw };
}

// ------------------------------------------------------------------ risposte con un tocco

const LINK = /(?<!!)\[([^[\]]+)\]\(\s*ghostex-answer:([\w-]{1,16})(?:=([^\s)]*))?(?:\s+["'(]?([^"')]*)["')]?)?\s*\)/g;
const plain = (s: string) =>
  s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[_~]+|[_~]+$/g, "")
    .trim();
const words = (line: string) => plain(line.replace(/^\s*(?:(?:\d{1,9}[.)]|[-*+])\s+)?/, ""));
const uri = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
/** "Q12: Cosa?" → "Cosa?"; null se non comincia con il tag */
function afterTag(text: string, tag: string): string | null {
  if (text.slice(0, tag.length).toLowerCase() !== tag.toLowerCase() || /^[\p{L}\p{N}_]/u.test(text.slice(tag.length))) return null;
  return text.slice(tag.length).replace(/^[\s:.)-]+/, "").trim();
}

function inlineForm(tag: string, title: string, asWritten: string, choices: FormChoice[]): Form {
  const sent = choices.map(({ label, value, recommended }) => ({ label, value, recommended }));
  const id = formId(JSON.stringify({ inline: true, title: asWritten, submit: "Send", questions: [{ tag, name: tag, title: asWritten, choices: sent }] }));
  return { id, title, inline: true, questions: [{ key: tag, tag, title, detail: "", multiple: false, text: false, placeholder: "", choices, picked: [] }] };
}

/** Le domande di una riga e la riga senza indirizzi: "Unisco? Sì · No" */
function readLine(lines: string[], at: number): { forms: Form[]; text: string } | null {
  const line = lines[at];
  if (!line.includes("ghostex-answer:")) return null;
  // il codice fra apici inversi non conta, ma le posizioni restano quelle
  const masked = line.replace(/(`+)[^`]*\1/g, (c) => " ".repeat(c.length));
  const links = [...masked.matchAll(LINK)];
  if (!links.length) return null;
  const byTag = new Map<string, { tag: string; start: number; choices: FormChoice[] }>();
  for (const m of links) {
    const label = plain(line.slice(m.index + 1, m.index + 1 + m[1].length));
    const q = byTag.get(m[2].toUpperCase()) ?? { tag: m[2], start: m.index, choices: [] };
    byTag.set(m[2].toUpperCase(), q);
    const value = uri(m[3] ?? "").trim() || label;
    if (q.choices.length < 8 && !q.choices.some((c) => c.value === value)) q.choices.push({ label, detail: "", value, recommended: /^recommended$/i.test((m[4] ?? "").trim()) });
  }
  const above = lines.slice(0, at).reverse().filter((l) => l.trim() && !l.includes("ghostex-answer:"));
  const forms: Form[] = [];
  for (const { tag, start, choices } of byTag.values()) {
    const own = words(line.slice(0, start).replace(LINK, ""));
    // la domanda: la riga che comincia con il tag, se no le parole prima dei link, se no la riga che nomina il tag o quella sopra
    const led = above.find((l) => afterTag(words(l), tag) !== null);
    const named = above.find((l) => new RegExp(`(?<!\\w)${tag}(?!\\w)`, "i").test(words(l)));
    const source = led ? words(led) : own || words(named ?? above[0] ?? "");
    const title = afterTag(source, tag) ?? source;
    if (title) forms.push(inlineForm(tag, title, own || words(named ?? above[0] ?? ""), choices));
  }
  const last = links.at(-1)!;
  return { forms, text: line.slice(0, links[0].index) + links.map((m) => plain(line.slice(m.index + 1, m.index + 1 + m[1].length))).join(" · ") + line.slice(last.index + last[0].length) };
}

// ------------------------------------------------------------------ una risposta intera

const shown = (f: Form) => [`**${f.title}**`, "", ...f.questions.map((q) => `- ${q.tag ? `${q.tag}: ` : ""}${q.title}`)].join("\n");

/** Le domande di una risposta e il suo testo da leggere, senza JSON e senza indirizzi. */
export function readReply(markdown: string): { text: string; forms: Form[]; withdraw: string[] } {
  if (!/ghostex-answer:|(`{3}|~{3})\s*(questions|visual)/i.test(markdown)) return { text: markdown, forms: [], withdraw: [] };
  const lines = markdown.split("\n");
  const out: string[] = [];
  const forms: Form[] = [];
  const withdraw: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(lines[i]);
    if (fence) {
      const close = new RegExp(`^\\s*\\${fence[1][0]}{${fence[1].length},}\\s*$`);
      let end = i + 1;
      while (end < lines.length && !close.test(lines[end])) end++;
      const body = lines.slice(i + 1, end).join("\n");
      const closed = end < lines.length;
      const lang = fence[2].toLowerCase();
      const block = closed && lang === "questions" ? parseBlock(body) : null;
      const page = closed && lang === "visual" ? pageTitle(body) : null;
      if (block) {
        withdraw.push(...block.withdraw);
        if (block.form) {
          forms.push(block.form);
          out.push(shown(block.form));
        }
      } else if (page) out.push(`*Pagina di Ghostex, si apre sul Mac: ${page}*`);
      else out.push(...lines.slice(i, end + 1));
      i = end;
      continue;
    }
    const asked = readLine(lines, i);
    if (asked) forms.push(...asked.forms.filter((f) => !forms.some((g) => g.inline && g.questions[0].tag === f.questions[0].tag)));
    out.push(asked?.text ?? lines[i]);
  }
  return { text: out.join("\n"), forms, withdraw };
}

function pageTitle(body: string): string | null {
  try {
    const v = JSON.parse(body) as Obj;
    return isObj(v) && v.page ? plain(str(v.title)) || "senza titolo" : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ i messaggi di chi risponde

const ENVELOPE = /<ghostex-page-answers\b([^>]*)>\s*([\s\S]*?)\s*<\/ghostex-page-answers>/g;
const SYSTEM = /\s*<ghostex-system>[\s\S]*?<\/ghostex-system>\s*/g;

function envelopes(text: string): { id: string; answers: Obj }[] {
  return [...text.matchAll(ENVELOPE)].map((m) => {
    let answers: unknown = {};
    try {
      answers = JSON.parse(m[2]);
    } catch {
      // resta l'id: la domanda è comunque chiusa
    }
    return { id: /\bpage="([0-9a-f]{32})"/i.exec(m[1])?.[1] ?? "", answers: isObj(answers) ? answers : {} };
  });
}

/** Il messaggio com'è da leggere: le risposte in chiaro, senza le note che Ghostex aggiunge per l'agente. */
export function readUser(text: string): string {
  if (!text.includes("<ghostex-")) return text;
  const say = (v: unknown) => (v === SKIPPED || v == null ? "saltata" : Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : JSON.stringify(v));
  return text
    .replace(SYSTEM, "\n\n")
    .replace(ENVELOPE, (all) =>
      envelopes(all)
        .flatMap((e) => Object.entries(e.answers).map(([k, v]) => `${k.replace(/ \(note\)$/, " (nota)")}: ${say(v)}`))
        .join("\n"),
    )
    .trim();
}

// ------------------------------------------------------------------ quali aspettano ancora

/** Le domande inviate da qui, finché la risposta non compare nella chat. */
const sent = new Map<string, number>();
const SENT_MS = 10 * 60_000;

/**
 * La domanda aperta da mostrare: la prima della risposta più recente che ne ha. Si chiude con la risposta (anche a parole:
 * "Q12: sì"), se l'agente la ritira o se la rifà con lo stesso tag.
 */
export function openForm(rows: { role: string; text: string }[], now = Date.now()): Form | null {
  let open: { row: number; form: Form }[] = [];
  const drop = (tags: string[]) => {
    const gone = new Set(tags.map((t) => t.toUpperCase()));
    open = open.flatMap(({ row, form }) => {
      const questions = form.questions.filter((q) => !q.tag || !gone.has(q.tag.toUpperCase()));
      return questions.length ? [{ row, form: { ...form, questions } }] : [];
    });
  };
  rows.forEach(({ role, text }, row) => {
    if (role === "assistant") {
      const { forms, withdraw } = readReply(text);
      drop([...withdraw, ...forms.flatMap((f) => f.questions.map((q) => q.tag).filter(Boolean))]);
      open.push(...forms.map((form) => ({ row, form })));
    } else if (role === "user") {
      const answered = envelopes(text);
      open = open.filter(({ form }) => !answered.some((e) => e.id === form.id));
      const byTag = answered.flatMap((e) => Object.entries(e.answers).flatMap(([k, v]) => (TAG.test(k) && v != null && v !== SKIPPED ? [k] : [])));
      const said = answered.length ? [] : [...text.matchAll(/^\s*(?:[-*]\s+)?([A-Za-z]{1,8}-?\d{1,6})\s*[:=]\s*\S/gm)].map((m) => m[1]);
      drop([...byTag, ...said]);
    }
  });
  for (const [id, at] of sent) if (now - at > SENT_MS) sent.delete(id);
  open = open.filter(({ form }) => !sent.has(form.id));
  const last = open.at(-1)?.row;
  return open.find((o) => o.row === last)?.form ?? null;
}

const escapeTitle = (t: string) =>
  t
    .replace(/&(?=(?:amp|quot|lt|gt);)/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\r\n]/g, " ");

/** Il messaggio che porta le risposte all'agente. Una domanda lasciata vuota vale come saltata. */
export function answerMessage(form: Form, selections: FormAnswer[]): string {
  if (!Array.isArray(selections) || selections.length !== form.questions.length) throw new BadRequest("risposte non valide");
  const out: Record<string, unknown> = {};
  form.questions.forEach((q, i) => {
    const note = str(selections[i]?.other).slice(0, 4_000);
    const indices = selections[i]?.indices ?? [];
    if (!Array.isArray(indices) || indices.some((n) => !Number.isInteger(n) || !q.choices[n])) throw new BadRequest("scelta non valida");
    if (q.text) {
      out[q.key] = note || SKIPPED;
      return;
    }
    const values = indices.map((n) => q.choices[n].value);
    if (!values.length && note) values.push("Other");
    out[q.key] = !values.length ? SKIPPED : q.multiple ? values : values[0];
    if (note) out[`${q.key} (note)`] = note;
  });
  return `<ghostex-page-answers page="${form.id}" title="${escapeTitle(form.title)}">\n${JSON.stringify(out, null, 2)}\n</ghostex-page-answers>`;
}

export const markSent = (id: string) => void sent.set(id, Date.now());
