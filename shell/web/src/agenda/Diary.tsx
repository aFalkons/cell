// Il diario: una pagina per giorno. Si scrive e basta: si salva da solo, prima sul
// telefono e dopo un secondo sul Mac. In alto l'umore; sotto le domande della sera, il lavoro degli agenti di quel
// giorno (da inserire con un tocco) e com'era lo stesso giorno gli anni prima.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { View } from "../App";
import { onCell, onPhone } from "../bridge";
import { Icon } from "../icons";
import { Sheet, useToast } from "../ui";
import { addDays, capitalize, fmtDay, fmtMonth, relDay, today } from "./core";
import { DEFAULT_QUESTIONS, excerpt, isEmpty, MOODS, moodEmoji, workMarkdown, workSummary, words, yearsBefore, type DayWork } from "./diaryFormat";
import { useDictation } from "./dictation";
import { diaryStore, useDiary, type LocalPage } from "./diaryStore";
import "../styles/agenda.css";

const QUESTIONS_KEY = "cell.diary.questions";

function savedQuestions(): string[] {
  try {
    const q = JSON.parse(localStorage.getItem(QUESTIONS_KEY) ?? "null") as unknown;
    return Array.isArray(q) && q.every((x) => typeof x === "string") ? q : DEFAULT_QUESTIONS;
  } catch {
    return DEFAULT_QUESTIONS;
  }
}

/** "domenica 22 novembre", con l'anno se non è quest'anno. */
export function diaryTitle(date: string, todayStr = today()) {
  const d = fmtDay(date);
  return date.slice(0, 4) === todayStr.slice(0, 4) ? d : `${d} ${date.slice(0, 4)}`;
}

/** "22 novembre", con l'anno se non è quest'anno. */
const shortTitle = (date: string, todayStr: string) => {
  const d = fmtDay(date).replace(/^\S+\s/, "");
  return date.slice(0, 4) === todayStr.slice(0, 4) ? d : `${d} ${date.slice(0, 4)}`;
};
const weekdayName = (date: string) => fmtDay(date).split(" ")[0];

/** Appende un pezzo in fondo, con una riga vuota prima se serve. */
const append = (text: string, piece: string) => (text.replace(/\s+$/, "") ? `${text.replace(/\s+$/, "")}\n\n${piece}` : piece);

export function Diary({ date, back }: { date?: string; back: () => void; go: (v: View) => void }) {
  const toast = useToast();
  const { pages, version, state } = useDiary();
  const [day, setDay] = useState(date ?? today());
  const [todayStr, setToday] = useState(today());
  const [listOpen, setListOpen] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const page: LocalPage | undefined = pages.get(day);
  const text = page?.text ?? "";

  useEffect(() => setDay(date ?? today()), [date]);
  useEffect(() => {
    void diaryStore.sync();
    const poll = setInterval(() => document.visibilityState === "visible" && void diaryStore.sync(), 20_000);
    const hidden = () => document.visibilityState === "hidden" && diaryStore.flush();
    document.addEventListener("visibilitychange", hidden);
    const off = onCell("resume", () => {
      setToday(today());
      void diaryStore.sync();
    });
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", hidden);
      off();
      diaryStore.flush();
    };
  }, []);

  const pick = (d: string) => {
    diaryStore.flush();
    setDay(d);
    // stessa schermata, un altro giorno: l'indirizzo cambia senza aggiungere passi a Indietro
    history.replaceState(history.state, "", d === today() ? "#/diario" : `#/diario/${d}`);
  };

  // il campo cresce con il testo (la pagina scorre); il cursore va dove l'ha chiesto chi ha inserito qualcosa,
  // appena il testo nuovo è nel campo e prima di qualsiasi altra lettera
  const caretTo = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 180)}px`;
    if (caretTo.current != null) {
      el.setSelectionRange(caretTo.current, caretTo.current);
      caretTo.current = null;
    }
  }, [text, day]);

  const setText = (t: string) => diaryStore.save(day, { text: t });
  /** Aggiunge in fondo e porta il cursore lì, per continuare a scrivere. */
  const addAtEnd = (piece: string) => {
    const next = append(text, piece);
    // il fuoco va subito sul testo: restando sul bottone, uno spazio lo ripremerebbe
    ta.current?.focus();
    caretTo.current = next.length;
    setText(next);
  };
  /** La dettatura entra dove sta il cursore (o in fondo, se il campo non era attivo). */
  const insertAtCaret = (piece: string) => {
    const el = ta.current;
    const at = el && document.activeElement === el ? el.selectionStart : text.length;
    const before = text.slice(0, at);
    const after = text.slice(at);
    const glue = (before && !/\s$/.test(before) ? " " : "") + piece + (after && !/^\s/.test(after) ? " " : "");
    ta.current?.focus();
    caretTo.current = before.length + glue.length;
    setText(before + glue + after);
  };
  const dict = useDictation(insertAtCaret, (m) => toast(m));

  const conflict = diaryStore.conflicts.has(day);
  const pending = diaryStore.isPending(day);
  const status =
    state.status === "syncing" && pending
      ? "Salvo…"
      : pending
        ? state.status === "offline"
          ? "Sul telefono · arriva al Mac appena risponde"
          : "Sul telefono"
        : page && !isEmpty(page)
          ? "Salvato sul Mac"
          : "";
  const count = words(text);
  const rel = relDay(day, todayStr);

  return (
    <>
      <header className="session-head ag-head">
        <button className="back" onClick={back} aria-label="Indietro">
          <Icon name="back" size={22} />
        </button>
        <button className="session-head-body ag-title-btn" onClick={() => setListOpen(true)} aria-label="Tutte le pagine del diario">
          <span className="session-title">
            {shortTitle(day, todayStr)} <Icon name="down" size={16} />
          </span>
          <span className="session-meta">
            {capitalize(weekdayName(day))} · {rel === "oggi" || rel === "ieri" || rel === "domani" ? `diario di ${rel}` : "diario"}
            {state.status === "offline" ? " · Mac non raggiungibile" : ""}
          </span>
        </button>
        <button className="icon-btn small" onClick={() => pick(addDays(day, -1))} aria-label="Giorno prima">
          <Icon name="back" size={18} />
        </button>
        <button className="icon-btn small" onClick={() => pick(addDays(day, 1))} aria-label="Giorno dopo">
          <Icon name="right" size={18} />
        </button>
      </header>

      <main className="scroll dy" key={day}>
        <div className="dy-moods" role="radiogroup" aria-label="Umore">
          {MOODS.map((m) => (
            <button
              key={m.value}
              role="radio"
              aria-checked={page?.mood === m.value}
              aria-label={m.label}
              className={page?.mood === m.value ? "on" : ""}
              onClick={() => diaryStore.save(day, { mood: page?.mood === m.value ? null : m.value })}
            >
              {m.emoji}
            </button>
          ))}
        </div>

        {conflict && (
          <div className="banner dy-conflict">
            <span>La pagina era cambiata anche sul Mac: ho tenuto tutte e due le versioni, una sotto l'altra.</span>
            <button className="chip" onClick={() => diaryStore.seenConflict(day)}>
              Ok
            </button>
          </div>
        )}

        <textarea
          ref={ta}
          className="dy-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={rel === "oggi" ? "Com'è andata oggi?" : "Scrivi qualcosa di questo giorno"}
          aria-label="Pagina del diario"
          spellCheck
        />

        <Tags tags={page?.tags ?? []} onChange={(tags) => diaryStore.save(day, { tags })} />

        <Questions day={day} todayStr={todayStr} add={(q) => addAtEnd(`**${q}**\n`)} />
        <Work day={day} todayStr={todayStr} add={(md) => addAtEnd(md)} />
        <YearsAgo day={day} todayStr={todayStr} pages={pages} version={version} open={pick} />
      </main>

      <footer className="dy-foot">
        {dict.state === "recording" ? (
          <>
            <span className="dy-rec" />
            <span className="dy-rec-time">
              {Math.floor(dict.secs / 60)}:{String(dict.secs % 60).padStart(2, "0")}
            </span>
            <span className="dy-level">
              <span style={{ width: `${Math.round(dict.level * 100)}%` }} />
            </span>
            <button className="btn" onClick={dict.cancel}>
              Annulla
            </button>
            <button className="btn primary" onClick={() => void dict.toggle()}>
              Fatto
            </button>
          </>
        ) : (
          <>
            <button className="btn dy-mic" onClick={() => void dict.toggle()} disabled={dict.state === "transcribing"}>
              {dict.state === "transcribing" ? "Trascrivo sul Mac…" : "🎙 Detta"}
            </button>
            <span className="dy-status">{[count ? (count === 1 ? "1 parola" : `${count} parole`) : "", status].filter(Boolean).join(" · ")}</span>
          </>
        )}
      </footer>

      {listOpen && (
        <PagesSheet
          pages={pages}
          version={version}
          todayStr={todayStr}
          onClose={() => setListOpen(false)}
          open={(d) => {
            setListOpen(false);
            pick(d);
          }}
        />
      )}
    </>
  );
}

function Tags({ tags, onChange }: { tags: string[]; onChange: (t: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const t = draft.replace(/[,#[\]]/g, " ").trim();
    if (t && !tags.includes(t)) onChange([...tags, t]);
    setDraft("");
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    }
  };
  return (
    <div className="dy-tags">
      {tags.map((t) => (
        <button key={t} className="chip dy-tag" onClick={() => onChange(tags.filter((x) => x !== t))} aria-label={`Togli il tag ${t}`}>
          #{t} <Icon name="close" size={12} />
        </button>
      ))}
      <input className="dy-tag-input" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={key} onBlur={add} placeholder="+ tag" enterKeyHint="done" aria-label="Aggiungi un tag" />
    </div>
  );
}

/** Una sezione che si apre e si chiude, come "Senza data" nell'agenda. */
function Fold({ title, hint, startOpen = false, children }: { title: string; hint?: string; startOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <section className="ag-section dy-fold">
      <button className="ag-section-title ag-fold" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Icon name={open ? "down" : "right"} size={14} />
        <span className="dy-fold-title">{title}</span>
        {hint && <span className="dy-hint">{hint}</span>}
      </button>
      {open && children}
    </section>
  );
}

function Questions({ day, todayStr, add }: { day: string; todayStr: string; add: (q: string) => void }) {
  const [questions, setQuestions] = useState(savedQuestions);
  const [editing, setEditing] = useState(false);
  // la sera, sulla pagina di oggi, le domande si vedono già aperte
  const evening = day === todayStr && new Date().getHours() >= 19;
  return (
    <Fold key={day} title="Domande della sera" startOpen={evening}>
      <div className="dy-questions">
        {questions.map((q) => (
          <button key={q} className="chip" onClick={() => add(q)}>
            {q}
          </button>
        ))}
        <button className="chip dy-edit" onClick={() => setEditing(true)}>
          <Icon name="pencil" size={12} /> Cambia
        </button>
      </div>
      {editing && (
        <QuestionsSheet
          questions={questions}
          onClose={() => setEditing(false)}
          onSave={(q) => {
            setQuestions(q);
            try {
              localStorage.setItem(QUESTIONS_KEY, JSON.stringify(q));
            } catch {
              // restano per questa volta
            }
          }}
        />
      )}
    </Fold>
  );
}

function QuestionsSheet({ questions, onClose, onSave }: { questions: string[]; onClose: () => void; onSave: (q: string[]) => void }) {
  const [text, setText] = useState(questions.join("\n"));
  const save = () => {
    const q = text
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    onSave(q.length ? q : DEFAULT_QUESTIONS);
    onClose();
  };
  return (
    <Sheet title="Domande della sera" onClose={onClose}>
      <div className="ag-form">
        <label className="ag-label" htmlFor="dy-q">
          Una per riga. Toccandone una la trovi in fondo alla pagina.
        </label>
        <textarea id="dy-q" className="field ag-notes" rows={6} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="sheet-row">
          <button className="btn" onClick={() => setText(DEFAULT_QUESTIONS.join("\n"))}>
            Quelle di partenza
          </button>
          <button className="btn primary" onClick={save}>
            Salva
          </button>
        </div>
      </div>
    </Sheet>
  );
}

// il lavoro di un giorno passato non cambia più: lo si chiede al Mac una volta sola
const workCache = new Map<string, DayWork>();

function Work({ day, todayStr, add }: { day: string; todayStr: string; add: (md: string) => void }) {
  const [work, setWork] = useState<DayWork | null>(() => workCache.get(day) ?? null);
  const [error, setError] = useState<string | null>(null);
  const future = day > todayStr;
  useEffect(() => {
    setWork(workCache.get(day) ?? null);
    setError(null);
    if (future) return;
    let live = true;
    fetch(`/api/diary/work?date=${day}`)
      .then(async (r) => {
        const res = (await r.json().catch(() => ({}))) as DayWork & { error?: string };
        if (!r.ok) throw new Error(res.error ?? `l'hub ha risposto ${r.status}`);
        if (day < todayStr) workCache.set(day, res);
        if (live) setWork(res);
      })
      .catch((e: Error) => live && setError(e instanceof TypeError ? "Serve il Mac" : e.message));
    return () => {
      live = false;
    };
  }, [day, todayStr, future]);
  if (future) return null;
  const summary = work ? workSummary(work) : error ?? "…";
  return (
    <Fold key={day} title="Lavoro degli agenti" hint={summary}>
      {work && work.projects.length > 0 ? (
        <div className="dy-work">
          {work.projects.map((p) => (
            <div key={p.name} className="dy-work-p">
              <b>{p.name}</b>
              {p.sessions.length > 0 && <span>{p.sessions.join(" · ")}</span>}
              {p.commits.slice(0, 4).map((c) => (
                <small key={c.sha}>{c.subject}</small>
              ))}
              {p.commits.length > 4 && <small>e altri {p.commits.length - 4} commit</small>}
            </div>
          ))}
          <button className="btn" onClick={() => add(workMarkdown(work))}>
            Inserisci nella pagina
          </button>
        </div>
      ) : (
        <div className="ag-nothing">{work ? "Nessuna sessione e nessun commit in questo giorno." : error ? `${error}.` : "Chiedo al Mac…"}</div>
      )}
    </Fold>
  );
}

function YearsAgo({ day, todayStr, pages, version, open }: { day: string; todayStr: string; pages: Map<string, LocalPage>; version: number; open: (d: string) => void }) {
  const found = useMemo(() => {
    const out: { n: number; page: LocalPage }[] = [];
    for (let n = 1; n <= 10; n++) {
      const p = pages.get(yearsBefore(day, n));
      if (p && !isEmpty(p)) out.push({ n, page: p });
    }
    return out;
  }, [day, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!found.length) return null;
  return (
    <section className="ag-section">
      <div className="ag-section-title">{day === todayStr ? "Lo stesso giorno, gli anni prima" : "Gli anni prima"}</div>
      {found.map(({ n, page }) => (
        <button key={page.date} className="dy-card" onClick={() => open(page.date)}>
          <span className="dy-card-head">
            {n === 1 ? "Un anno fa" : `${n} anni fa`} · {diaryTitle(page.date, todayStr)} {moodEmoji(page.mood)}
          </span>
          <span className="dy-card-text">{excerpt(page.text, 240) || "Solo l'umore"}</span>
        </button>
      ))}
    </section>
  );
}

function PagesSheet({ pages, version, todayStr, onClose, open }: { pages: Map<string, LocalPage>; version: number; todayStr: string; onClose: () => void; open: (d: string) => void }) {
  const list = useMemo(
    () => [...pages.values()].filter((p) => !isEmpty(p)).sort((a, b) => b.date.localeCompare(a.date)),
    [version], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return (
    <Sheet title="Il diario" onClose={onClose}>
      <div className="ag-sheet-list dy-pages">
        {!list.length && <div className="ag-nothing">Ancora nessuna pagina. Quella di oggi la trovi aprendo il diario.</div>}
        {list.map((p, i) => (
          <div key={p.date}>
            {(i === 0 || list[i - 1].date.slice(0, 7) !== p.date.slice(0, 7)) && <div className="ag-sub-title">{capitalize(fmtMonth(p.date))}</div>}
            <button className="dy-card" onClick={() => open(p.date)}>
              <span className="dy-card-head">
                {capitalize(relDay(p.date, todayStr) === "oggi" ? "oggi" : relDay(p.date, todayStr) === "ieri" ? "ieri" : diaryTitle(p.date, todayStr))} {moodEmoji(p.mood)}
                {p.tags.length > 0 && <span className="dy-card-tags">{p.tags.map((t) => `#${t}`).join(" ")}</span>}
              </span>
              <span className="dy-card-text">{excerpt(p.text, 140) || "Solo l'umore"}</span>
            </button>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

/** La riga del diario in fondo a una giornata dell'agenda: l'inizio della pagina, oppure l'invito a scriverla. */
export function DiaryRow({ day, todayStr, page, open }: { day: string; todayStr: string; page: LocalPage | undefined; open: () => void }) {
  const written = page && !isEmpty(page);
  if (!written && day > todayStr) return null;
  return (
    <button className={`dy-row${written ? "" : " empty"}`} onClick={open}>
      <Icon name="book" size={16} />
      {written ? (
        <span className="dy-row-text">
          {moodEmoji(page.mood)} {excerpt(page.text, 120) || "Solo l'umore"}
        </span>
      ) : (
        <span className="dy-row-text">{day === todayStr ? "Scrivi il diario di oggi" : "Scrivi il diario di questo giorno"}</span>
      )}
      <Icon name="right" size={14} />
    </button>
  );
}
