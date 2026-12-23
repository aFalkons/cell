// Il diario: una pagina Markdown per giorno, in ~/Agenda/diario/AAAA/AAAA-MM-GG.md.
// Lo stesso codice legge e scrive le pagine sul Mac (hub/diary.ts) e sul telefono.
// Si chiama diaryFormat e non diary: il disco del Mac non distingue le maiuscole, e "./diary" si confonderebbe con Diary.tsx.
//
//   ---
//   data: 2026-11-22
//   umore: 4
//   tag: [cell-agent, famiglia]
//   ---
//   Oggi ho finito lo swipe dal basso…
//
// Le righe dell'intestazione che non conosciamo (aggiunte a mano) restano com'erano.
import { isDate } from "./core";

export type Page = {
  date: string;
  /** 1 (male) … 5 (benissimo), null se non scelto */
  mood: number | null;
  tags: string[];
  /** il corpo, in Markdown */
  text: string;
  /** righe dell'intestazione scritte a mano, da non perdere */
  extra: string[];
};

export const MOODS: { value: number; emoji: string; label: string }[] = [
  { value: 1, emoji: "😞", label: "Male" },
  { value: 2, emoji: "🙁", label: "Così così" },
  { value: 3, emoji: "😐", label: "Normale" },
  { value: 4, emoji: "🙂", label: "Bene" },
  { value: 5, emoji: "😄", label: "Benissimo" },
];
export const moodEmoji = (m: number | null | undefined) => MOODS.find((x) => x.value === m)?.emoji ?? "";

export const DEFAULT_QUESTIONS = ["Com'è andata oggi?", "Cosa ho imparato?", "Cosa mi ha fatto piacere?", "Cosa voglio fare domani?"];

export const MAX_TEXT = 200_000;
const MAX_TAGS = 20;

/** Il corpo come si salva: senza spazi in fondo (così leggere e riscrivere dà lo stesso file). */
export const cleanText = (t: string) => t.replace(/\s+$/, "");

/** I tag come si salvano: senza virgole e parentesi (romperebbero l'intestazione), niente doppi. */
export function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const t of tags) {
    const s = String(t).replace(/[,[\]#\n\r]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, MAX_TAGS);
}

export const emptyPage = (date: string): Page => ({ date, mood: null, tags: [], text: "", extra: [] });
export const isEmpty = (p: Pick<Page, "text" | "mood" | "tags">) => !cleanText(p.text) && p.mood == null && p.tags.length === 0;

/** Legge un file del diario. La data viene dal nome del file, non dall'intestazione. */
export function parsePage(date: string, md: string): Page {
  const page = emptyPage(date);
  const src = md.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const head = src.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!head) return { ...page, text: cleanText(src) };
  for (const line of head[1].split("\n")) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    const key = kv?.[1].toLowerCase();
    const value = kv?.[2].trim() ?? "";
    if (key === "data") continue;
    if (key === "umore" && /^[1-5]$/.test(value)) page.mood = Number(value);
    else if (key === "tag" || key === "tags") page.tags = cleanTags(value.replace(/^\[|\]$/g, "").split(","));
    else if (line.trim()) page.extra.push(line);
  }
  // una riga vuota dopo l'intestazione (scritta a mano) non fa parte del testo
  page.text = cleanText(src.slice(head[0].length).replace(/^\n/, ""));
  return page;
}

export function formatPage(p: Page): string {
  const head = [`data: ${p.date}`];
  if (p.mood != null) head.push(`umore: ${p.mood}`);
  if (p.tags.length) head.push(`tag: [${p.tags.join(", ")}]`);
  head.push(...p.extra);
  const text = cleanText(p.text);
  return `---\n${head.join("\n")}\n---\n${text ? `${text}\n` : ""}`;
}

/** La prima frase che dice qualcosa, senza la punteggiatura del Markdown: per le righe dell'agenda. */
export function excerpt(text: string, max = 90): string {
  for (const raw of text.split("\n")) {
    const line = raw
      .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+)/, "")
      .replace(/[*_`~]+/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .trim();
    if (!line || /^-{3,}$/.test(line)) continue;
    return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
  }
  return "";
}

export const words = (text: string) => (text.match(/[\p{L}\p{N}'’]+/gu) ?? []).length;

/** Lo stesso giorno n anni prima (il 29 febbraio diventa il 28). */
export const yearsBefore = (date: string, n: number) => Temporal.PlainDate.from(date).subtract({ years: n }).toString();

/** La data di una pagina: AAAA-MM-GG e un giorno che esiste. */
export function validDate(d: unknown): d is string {
  if (typeof d !== "string" || !isDate(d)) return false;
  try {
    Temporal.PlainDate.from(d, { overflow: "reject" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Due versioni della stessa pagina cambiate in posti diversi. Il testo non si perde mai:
 * se una versione contiene già l'altra si tiene la più lunga, altrimenti si tengono tutte e due, una sotto l'altra.
 * L'umore scelto sul telefono vince (se c'è); i tag si sommano.
 */
export function mergePages(mac: Page, phone: Pick<Page, "text" | "mood" | "tags">, note: string): { page: Page; conflict: boolean } {
  const a = cleanText(mac.text);
  const b = cleanText(phone.text);
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  let text: string;
  let conflict = false;
  if (squash(b).includes(squash(a))) text = b;
  else if (squash(a).includes(squash(b))) text = a;
  else {
    text = `${a}\n\n---\n\n*${note}*\n\n${b}`;
    conflict = true;
  }
  return { page: { ...mac, text, mood: phone.mood ?? mac.mood, tags: cleanTags([...mac.tags, ...phone.tags]) }, conflict };
}

/** Il lavoro degli agenti di un giorno, come lo restituisce l'hub (GET /api/diary/work). */
export type DayWork = {
  date: string;
  projects: { name: string; sessions: string[]; commits: { sha: string; subject: string }[] }[];
};

/** Il lavoro degli agenti come pezzo di diario, da inserire con un tocco. */
export function workMarkdown(w: DayWork, maxCommits = 6): string {
  const parts: string[] = ["**Il lavoro degli agenti**"];
  for (const p of w.projects) {
    const bits = [p.sessions.length ? p.sessions.join(", ") : "", p.commits.length ? (p.commits.length === 1 ? "1 commit" : `${p.commits.length} commit`) : ""].filter(Boolean);
    parts.push(`- **${p.name}**: ${bits.join(" · ")}`);
    for (const c of p.commits.slice(0, maxCommits)) parts.push(`  - ${c.subject}`);
    if (p.commits.length > maxCommits) parts.push(`  - e altri ${p.commits.length - maxCommits}`);
  }
  return parts.join("\n");
}

export function workSummary(w: DayWork): string {
  const s = w.projects.reduce((n, p) => n + p.sessions.length, 0);
  const c = w.projects.reduce((n, p) => n + p.commits.length, 0);
  if (!s && !c) return "niente";
  return [s ? (s === 1 ? "1 sessione" : `${s} sessioni`) : "", c ? (c === 1 ? "1 commit" : `${c} commit`) : ""].filter(Boolean).join(", ");
}
