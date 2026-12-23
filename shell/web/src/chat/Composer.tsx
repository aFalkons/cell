// Il composer: campo che cresce, Invia (tenendo premuto: in coda / interrompi e invia), Ferma, la coda.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { canRecord, cell, onPhone } from "../bridge";
import { openVoiceHelp, voiceMissing } from "../VoiceHelp";
import { hub, type Attachment, type Suggestion, type SavedPrompt } from "../hub";
import { ActionSheet, PromptSheet, Sheet, useLongPress, useRunner } from "../ui";
import { takeDraft, type DraftMode } from "./draft";
import { ScheduledList, ScheduleSheet } from "./Schedule";
import { applySuggestion, findTrigger, SuggestPopup, useSuggestions } from "./Suggest";
import type { ChatDoc } from "./useChat";

type Mode = "send" | "queue" | "interrupt";

function QueueList({ id, queue, refresh }: { id: string; queue: ChatDoc["queue"]; refresh: () => void }) {
  const run = useRunner();
  const [menu, setMenu] = useState<ChatDoc["queue"][number] | null>(null);
  const [edit, setEdit] = useState<ChatDoc["queue"][number] | null>(null);
  const act = (action: string, promptId: string, extra: object, ok: string) => run(() => hub.queue(id, action, promptId, extra), ok).then(refresh);
  if (!queue.length) return null;
  return (
    <div className="queue">
      <div className="queue-head">In coda · {queue.length}</div>
      {queue.map((q) => (
        <button key={q.id} className={`queue-item${q.state === "failed" ? " failed" : ""}`} onClick={() => setMenu(q)}>
          {q.text}
        </button>
      ))}
      {menu && (
        <ActionSheet
          title="Messaggio in coda"
          subtitle={menu.text.slice(0, 160)}
          onClose={() => setMenu(null)}
          actions={[
            { label: "Invia adesso", onPick: () => act("send", menu.id, {}, "Inviato") },
            { label: "Modifica", keepOpen: true, onPick: () => (setEdit(menu), setMenu(null)) },
            { label: "Elimina", danger: true, onPick: () => act("delete", menu.id, {}, "Eliminato") },
          ]}
        />
      )}
      {edit && (
        <PromptSheet
          title="Modifica messaggio"
          initial={edit.text}
          onClose={() => setEdit(null)}
          onSubmit={(text) => act("edit", edit.id, { text }, "Modificato")}
        />
      )}
    </div>
  );
}

/** I prompt salvati (libreria di Ghostex): tocco → nel composer, ✕ → cancella. */
function SavedPrompts({ projectId, onPick, close }: { projectId?: string; onPick: (text: string) => void; close: () => void }) {
  const run = useRunner();
  const [list, setList] = useState<SavedPrompt[] | null>(null);
  const load = () => hub.savedPrompts(projectId).then((r) => setList(r.prompts), () => setList([]));
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet title="Prompt salvati" onClose={close}>
      {!list && <p className="empty">Carico…</p>}
      {list?.length === 0 && <p className="empty">Nessun prompt salvato. Tieni premuto un tuo messaggio → Salva prompt.</p>}
      <div className="pick-list">
        {list?.map((p) => (
          <div key={p.promptId} className="saved">
            <button className="pick" onClick={() => (onPick(p.content), close())}>
              <span className="saved-text">{p.content}</span>
              {p.projectName && <span className="pick-hint">{p.projectName}</span>}
            </button>
            <button className="saved-del" aria-label="Cancella" onClick={() => run(async () => (await hub.deleteSavedPrompt(p.promptId), load()), "Cancellato")}>
              ✕
            </button>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

export function Composer({ id, doc, working, refresh }: { id: string; doc: ChatDoc | null; working: boolean; refresh: () => void }) {
  const run = useRunner();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [saved, setSaved] = useState(false);
  const [later, setLater] = useState(false);
  const [scheduledVersion, setScheduledVersion] = useState(0);
  const [files, setFiles] = useState<(Attachment & { name: string; preview?: string })[]>([]);
  const [uploading, setUploading] = useState(0);
  const ta = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  // Popup `/` e `@` (Suggest.tsx): segue la parola sotto il cursore
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null); // inizio della parola chiusa con Esc
  const trigger = useMemo(() => findTrigger(text, Math.min(caret, text.length)), [text, caret]);
  const active = trigger && trigger.start !== dismissed ? trigger : null;
  const suggestions = useSuggestions(id, active);
  useEffect(() => {
    if (!trigger) setDismissed(null);
  }, [trigger]);
  const pick = (s: Suggestion) => {
    if (!active) return;
    const next = applySuggestion(text, active, s);
    setText(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(next.caret, next.caret);
    });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!active) return;
    if (e.key === "Tab" && suggestions.items.length) {
      e.preventDefault();
      pick(suggestions.items[0]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDismissed(active.start);
    }
  };

  /** Ogni file scelto si carica subito sul Mac; all'invio partono solo i riferimenti. */
  const upload = async (list: FileList | null) => {
    for (const f of Array.from(list ?? [])) {
      setUploading((n) => n + 1);
      const data = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(",")[1] ?? "");
        r.onerror = () => rej(r.error);
        r.readAsDataURL(f);
      });
      await run(async () => {
        const a = await hub.attach(id, { name: f.name, mime: f.type, data });
        setFiles((x) => [...x, { ...a, name: f.name, preview: f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined }]);
      });
      setUploading((n) => n - 1);
    }
    if (picker.current) picker.current.value = "";
  };

  // ---------------------------------------------------------------- dettatura
  // Registra sul telefono (nativo), trascrive sul Mac (whisper.cpp) e inserisce il testo al cursore:
  // non si invia mai da sola, così si può rileggere.
  const [dict, setDict] = useState<"idle" | "recording" | "transcribing">("idle");
  const [recStart, setRecStart] = useState(0);
  const [level, setLevel] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (dict !== "recording") return;
    const t = setInterval(() => {
      setLevel(cell.recordingLevel());
      tick((n) => n + 1);
    }, 100);
    return () => clearInterval(t);
  }, [dict]);
  // uscendo dalla sessione non si lascia il microfono acceso; ma solo se la registrazione è nostra: nella vista
  // divisa del telefono girato ci sono più composer montati, e chiudendone uno non si spegne il vocale di un altro
  const mine = useRef(false);
  useEffect(() => () => void (mine.current && cell.cancelRecording()), []);

  const insertAtCaret = (t: string) => {
    const at = Math.min(caret, text.length);
    const before = text.slice(0, at);
    const after = text.slice(at);
    const piece = (before && !/\s$/.test(before) ? " " : "") + t + (after && !/^\s/.test(after) ? " " : "");
    const next = before + piece + after;
    const pos = before.length + piece.length;
    setText(next);
    setCaret(pos);
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(pos, pos);
    });
  };
  // Testo che arriva da fuori (menu dei messaggi, prompt salvati, #/s/<id>?draft=): mai inviato da solo.
  // Da Parla ("type") si scrive una lettera dopo l'altra, così lo vedi comparire; a mandarlo ci pensa l'hub.
  const typed = useRef<string | null>(null);
  const typing = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => () => clearInterval(typing.current), []);
  const fromOutside = useRef<(t: string, mode: DraftMode) => void>(() => {});
  fromOutside.current = (t, mode) => {
    if (mode === "insert") return insertAtCaret(t);
    if (mode === "type") {
      clearInterval(typing.current);
      typed.current = t;
      // al massimo un secondo e mezzo, come aspetta l'hub (hub/voice.ts, startSend)
      const step = Math.max(1, Math.ceil(t.length / 80));
      let n = 0;
      setText("");
      typing.current = setInterval(() => {
        n = Math.min(t.length, n + step);
        setText(t.slice(0, n));
        if (n >= t.length) clearInterval(typing.current);
      }, 18);
      return;
    }
    setText(t);
    setCaret(t.length);
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(t.length, t.length);
    });
  };
  useEffect(() => {
    const apply = () => {
      const d = takeDraft(id);
      if (d) fromOutside.current(d.text, d.mode);
    };
    apply();
    const on = (e: Event) => (e as CustomEvent<string>).detail === id && apply();
    window.addEventListener("cell:draft", on);
    // quello scritto da Parla è partito: via dal composer, il messaggio compare nella chat
    const sent = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== id || typed.current == null) return;
      clearInterval(typing.current);
      setText((cur) => (cur === typed.current || typed.current!.startsWith(cur) ? "" : cur));
      typed.current = null;
      refresh();
    };
    const unsent = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== id || typed.current == null) return;
      clearInterval(typing.current);
      setText(typed.current);
      typed.current = null;
    };
    window.addEventListener("cell:draft-sent", sent);
    window.addEventListener("cell:draft-unsent", unsent);
    return () => {
      window.removeEventListener("cell:draft", on);
      window.removeEventListener("cell:draft-sent", sent);
      window.removeEventListener("cell:draft-unsent", unsent);
    };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleDictation = async () => {
    if (dict === "transcribing") return;
    if (!canRecord) return openVoiceHelp();
    if (dict === "idle") {
      const r = await cell.startRecording();
      if (r === "ok") {
        mine.current = true;
        setRecStart(Date.now());
        setDict("recording");
      } else if (r === "permission") {
        await run(async () => {
          throw new Error("Consenti il microfono e tocca di nuovo");
        });
      } else {
        await run(async () => {
          throw new Error(r);
        });
      }
      return;
    }
    const wav = cell.stopRecording();
    mine.current = false;
    if (!wav) {
      setDict("idle");
      return;
    }
    setDict("transcribing");
    await run(async () => {
      const r = await hub.transcribe(wav).catch((e) => {
        if (!voiceMissing(e)) throw e;
        openVoiceHelp();
      });
      if (!r) return;
      const t = r.text;
      if (t) insertAtCaret(t);
      else throw new Error("Non ho sentito niente");
    });
    setDict("idle");
  };
  const cancelDictation = () => {
    cell.cancelRecording();
    mine.current = false;
    setDict("idle");
  };
  const secs = Math.floor((Date.now() - recStart) / 1000);

  // Il campo cresce con il testo fino a 6 righe circa
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [text]);

  const canSend = (!!text.trim() || files.length > 0) && uploading === 0;
  const send = async (mode: Mode) => {
    const t = text.trim();
    if (!canSend || busy) return;
    setBusy(true);
    const ok = await run(() => hub.send(id, t, mode, files.map(({ path, kind }) => ({ path, kind }))), mode === "queue" ? "Messo in coda" : undefined);
    if (ok) {
      setText("");
      setFiles([]);
      refresh();
    }
    setBusy(false);
  };
  // Tenendo premuto Invia: come mandarlo (se c'è testo) e i prompt salvati
  const press = useLongPress(
    () => setMenu(true),
    () => canSend && send("send"),
  );

  return (
    <>
      {doc && <QueueList id={id} queue={doc.queue} refresh={refresh} />}
      {(files.length > 0 || uploading > 0) && (
        <div className="attachments">
          {files.map((f, i) => (
            <span key={f.path} className="attachment">
              {f.preview ? <img src={f.preview} alt="" /> : <span className="attachment-kind">{f.kind}</span>}
              <span className="attachment-name">{f.name}</span>
              <button aria-label="Togli" onClick={() => setFiles((x) => x.filter((_, j) => j !== i))}>
                ×
              </button>
            </span>
          ))}
          {uploading > 0 && <span className="attachment">Carico…</span>}
        </div>
      )}
      {active && <SuggestPopup kind={active.kind} {...suggestions} onPick={pick} />}
      {dict !== "idle" && (
        <div className="dictation">
          {dict === "recording" ? (
            <>
              <span className="rec-dot" />
              <span className="rec-time">
                {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
              </span>
              <span className="rec-level">
                <span style={{ width: `${Math.round(level * 100)}%` }} />
              </span>
              <button onClick={cancelDictation}>Annulla</button>
            </>
          ) : (
            <>
              <span className="spinner" />
              <span className="rec-time">Trascrivo sul Mac…</span>
            </>
          )}
        </div>
      )}
      <ScheduledList id={id} version={scheduledVersion} />
      <footer className="composer">
        <input ref={picker} type="file" multiple hidden onChange={(e) => upload(e.target.files)} />
        <button className="attach" aria-label="Allega" onClick={() => picker.current?.click()}>
          +
        </button>
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder="Scrivi all'agente"
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          // mentre si scrive un /comando o un @file la tastiera non deve "correggerlo"; cambiare inputmode
          // obbliga la tastiera a rileggere il campo (spellcheck/autocorrect da soli non bastano)
          spellCheck={!active}
          autoCorrect={active ? "off" : "on"}
          inputMode={active ? "url" : "text"}
        />
        <button
          className={`mic${dict === "recording" ? " on" : ""}`}
          aria-label={dict === "recording" ? "Ferma e trascrivi" : "Detta"}
          disabled={dict === "transcribing"}
          onClick={toggleDictation}
        >
          {dict === "recording" ? "■" : "🎙"}
        </button>
        {working && !canSend ? (
          <button className="stop" onClick={() => run(() => hub.interrupt(id), "Fermato").then(refresh)}>
            Ferma
          </button>
        ) : (
          <button className="send" disabled={!canSend || busy} {...press}>
            Invia
          </button>
        )}
      </footer>
      {menu && (
        <ActionSheet
          title="Come lo mando?"
          subtitle={working ? "L'agente sta lavorando." : undefined}
          onClose={() => setMenu(false)}
          actions={[
            { label: "Invia adesso", onPick: () => send("send"), hidden: !canSend },
            { label: "Metti in coda (dopo il turno)", onPick: () => send("queue"), hidden: !canSend },
            { label: "Interrompi e invia", danger: true, onPick: () => send("interrupt"), hidden: !working || !canSend },
            { label: "Invia più tardi…", keepOpen: true, onPick: () => (setMenu(false), setLater(true)), hidden: !canSend || files.length > 0 },
            { label: "Prompt salvati…", keepOpen: true, onPick: () => (setMenu(false), setSaved(true)) },
            { label: "Salva questo testo", onPick: () => run(() => hub.stash(id, text), "Prompt salvato"), hidden: !text.trim() },
          ]}
        />
      )}
      {later && (
        <ScheduleSheet
          id={id}
          text={text}
          close={() => setLater(false)}
          done={() => {
            setText("");
            setScheduledVersion((v) => v + 1);
          }}
        />
      )}
      {saved && <SavedPrompts onPick={(t) => fromOutside.current(t, "replace")} close={() => setSaved(false)} />}
    </>
  );
}
