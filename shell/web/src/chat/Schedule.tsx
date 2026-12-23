// Invio programmato: il messaggio lo tiene l'hub sul Mac e lo manda all'ora scelta, oppure quando tutti gli agenti
// del progetto hanno finito. Sopra il composer, i messaggi in attesa con Annulla.
import { useEffect, useState } from "react";
import { hub, type ScheduledMsg } from "../hub";
import { Sheet, useRunner } from "../ui";

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
const day = (ms: number) => {
  const d = new Date(ms);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 86_400_000);
  if (d.toDateString() === today.toDateString()) return "oggi";
  if (d.toDateString() === tomorrow.toDateString()) return "domani";
  return d.toLocaleDateString("it-IT", { weekday: "short", day: "numeric", month: "short" });
};
export const whenLabel = (s: Pick<ScheduledMsg, "when" | "at">) => (s.when === "all-idle" ? "quando gli agenti finiscono" : `${day(s.at!)} alle ${hhmm(s.at!)}`);

/** Prossima occorrenza di un orario HH:MM (oggi, o domani se è già passato). */
function nextAt(time: string) {
  const [h, m] = time.split(":").map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  if (d.getTime() < Date.now() + 60_000) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function ScheduleSheet({ id, text, close, done }: { id: string; text: string; close: () => void; done: () => void }) {
  const run = useRunner();
  const [time, setTime] = useState("");
  const pick = async (body: { delayMs?: number; at?: number; when?: "all-idle" }, label: string) => {
    if (await run(() => hub.schedule(id, { text, ...body }), `Programmato: ${label}`)) {
      done();
      close();
    }
  };
  const presets: [string, number][] = [
    ["Tra 15 minuti", 15],
    ["Tra 30 minuti", 30],
    ["Tra 1 ora", 60],
    ["Tra 3 ore", 180],
  ];
  return (
    <Sheet title="Invia più tardi" onClose={close}>
      <div className="sheet-detail">«{text.slice(0, 120)}{text.length > 120 ? "…" : ""}»</div>
      <div className="pick-list">
        {presets.map(([label, min]) => (
          <button key={min} className="pick" onClick={() => pick({ delayMs: min * 60_000 }, label.toLowerCase())}>
            <span className="pick-label">{label}</span>
            <span className="pick-hint">alle {hhmm(Date.now() + min * 60_000)}</span>
          </button>
        ))}
        <button className="pick" onClick={() => pick({ at: nextAt("09:00") }, "domattina alle 9")}>
          <span className="pick-label">Domattina alle 9</span>
        </button>
        <button className="pick" onClick={() => pick({ when: "all-idle" }, "quando gli agenti finiscono")}>
          <span className="pick-label">Quando finiscono tutti gli agenti del progetto</span>
          <span className="pick-hint">parte quando nessun agente del progetto lavora da 10 secondi (anche subito, se sono già fermi)</span>
        </button>
      </div>
      <div className="sheet-label">A un'ora precisa</div>
      <div className="sheet-row">
        <input className="field" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        <button className="btn primary" disabled={!time} onClick={() => pick({ at: nextAt(time) }, `${day(nextAt(time))} alle ${time}`)}>
          Programma
        </button>
      </div>
    </Sheet>
  );
}

/** I messaggi programmati di questa sessione, sopra il composer. */
export function ScheduledList({ id, version }: { id: string; version: number }) {
  const run = useRunner();
  const [items, setItems] = useState<ScheduledMsg[]>([]);
  const load = () => hub.scheduled(id).then((r) => setItems(r.items), () => {});
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [id, version]); // eslint-disable-line react-hooks/exhaustive-deps
  // in attesa, e quelli andati male (da vedere e togliere); i già mandati no
  const shown = items.filter((s) => s.state !== "sent");
  if (!shown.length) return null;
  return (
    <div className="scheduled">
      {shown.map((s) => (
        <div key={s.id} className={`scheduled-row ${s.state}`}>
          <span className="scheduled-icon">{s.state === "waiting" || s.state === "sending" ? "⏱" : "!"}</span>
          <span className="scheduled-text">
            <b>{s.state === "failed" ? "Non inviato" : s.state === "missed" ? "Perso" : s.state === "sending" ? "Invio…" : whenLabel(s)}</b> · {s.text}
          </span>
          {s.state !== "sending" && (
            <button className="scheduled-cancel" aria-label="Annulla" onClick={() => run(async () => (await hub.cancelScheduled(s.id), load()), "Tolto")}>
              ✕
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
