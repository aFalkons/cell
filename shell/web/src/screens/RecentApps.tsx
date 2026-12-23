// App aperte: le app vere aperte sul telefono, in una griglia di anteprime piccole (3 per riga, scorre solo in
// verticale). Si apre dalla mezzaluna. Lo swipe dal basso invece riporta al cockpit (l'aiutante lo prende ad Android).
// Tocca per aprire, trascina di lato o ✕ per chiudere. I dati li dà l'aiutante root di Cell (Recents.java).
import { useEffect, useRef, useState } from "react";
import type { View } from "../App";
import { cell, onCell, onPhone, recentsCall, type RecentTask } from "../bridge";
import { Icon } from "../icons";
import { IconButton, ScreenHeader, useToast } from "../ui";
import "./RecentApps.css";

/** Anteprime già lette, per non richiederle ogni volta (chiave: task + ultima attività). */
const thumbs = new Map<string, string>();
const thumbKey = (t: RecentTask) => `${t.taskId}:${t.lastActive}`;

const MOCK: RecentTask[] = [
  { taskId: 1, pkg: "mock.browser", activity: "", label: "Browser", lastActive: 3, running: true },
  { taskId: 2, pkg: "mock.impostazioni", activity: "", label: "Impostazioni", lastActive: 2, running: true },
  { taskId: 3, pkg: "mock.tailscale", activity: "", label: "Tailscale", lastActive: 1, running: false },
];

function Tile({ t, thumb, open, close }: { t: RecentTask; thumb?: string; open: () => void; close: () => void }) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const swiping = useRef(false);
  const icon = onPhone ? cell.icon(t.pkg) : "";
  const end = () => {
    if (Math.abs(dx) > 70) {
      setDx(dx > 0 ? 400 : -400);
      setTimeout(close, 160);
    } else setDx(0);
    start.current = null;
  };
  return (
    <div
      className="recent-tile"
      style={{ transform: dx ? `translateX(${dx}px)` : undefined, opacity: dx ? Math.max(0.2, 1 - Math.abs(dx) / 220) : undefined }}
      onPointerDown={(e) => {
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        swiping.current = false;
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (!s) return;
        const mx = e.clientX - s.x;
        // trascinamento orizzontale = chiudi; verticale = scorrimento della griglia
        if (!swiping.current && Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(e.clientY - s.y)) {
          swiping.current = true;
          (e.currentTarget as HTMLElement).setPointerCapture(s.id);
        }
        if (swiping.current) setDx(mx);
      }}
      onPointerUp={() => (swiping.current ? end() : (start.current = null))}
      onPointerCancel={() => {
        start.current = null;
        setDx(0);
      }}
    >
      <button className="recent-thumb" onClick={() => !swiping.current && open()} aria-label={`Apri ${t.label}`}>
        {thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="recent-placeholder">{t.label.slice(0, 1)}</span>}
      </button>
      <div className="recent-label">
        {icon ? <img src={icon} alt="" /> : null}
        <span>{t.label}</span>
      </div>
      <button className="recent-close" onClick={close} aria-label={`Chiudi ${t.label}`}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

export function RecentApps({ back, go }: { back: () => void; go: (v: View) => void }) {
  const toast = useToast();
  const [tasks, setTasks] = useState<RecentTask[] | null>(onPhone ? null : MOCK);
  // root per l'aiutante: "ask" = mai concesso (si mostra Attiva), "waiting" = richiesta di Magisk aperta
  const [root, setRoot] = useState<"ok" | "ask" | "waiting">("ok");
  const [replace, setReplace] = useState(true);
  const [, setTick] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = async (askRoot = false) => {
    if (!onPhone) return;
    try {
      // senza root mai concesso non si avvia niente da soli: niente richieste di Magisk a sorpresa
      const st = await recentsCall<{ rootOk: boolean; replaceOverview: boolean }>({ cmd: "status" });
      setReplace(st.replaceOverview);
      if (!st.rootOk && !askRoot) {
        setRoot("ask");
        return;
      }
      if (!st.rootOk) setRoot("waiting");
      const r = await recentsCall<{ tasks: RecentTask[] }>({ cmd: "list" });
      setRoot("ok");
      setTasks(r.tasks);
      setError(null);
      // anteprime una alla volta (l'aiutante risponde a una richiesta per volta), le più recenti prima
      for (const t of r.tasks) {
        const k = thumbKey(t);
        if (thumbs.has(k)) continue;
        try {
          const s = await recentsCall<{ jpeg: string }>({ cmd: "snapshot", taskId: t.taskId });
          if (s.jpeg) thumbs.set(k, `data:image/jpeg;base64,${s.jpeg}`);
          setTick((n) => n + 1);
        } catch {}
      }
    } catch (e) {
      setError((e as Error).message);
      setRoot((r) => (r === "waiting" ? "ask" : r));
    }
  };
  const toggleReplace = async (v: boolean) => {
    setReplace(v);
    if (onPhone) await recentsCall({ cmd: "config", replaceOverview: v }).catch((e) => (setReplace(!v), toast((e as Error).message, true)));
  };
  // dopo "Apri Magisk", al ritorno su Cell si prova da soli ad avviare l'aiutante
  const fromMagisk = useRef(false);
  const openMagisk = () => {
    if (!onPhone) return toast("Aprirei Magisk");
    if (!cell.launch("com.topjohnwu.magisk")) return toast("Magisk non è installato", true);
    fromMagisk.current = true;
  };
  // si rilegge ogni volta che si arriva qui (anche con lo swipe da un'altra app) e quando Cell torna in primo piano
  useEffect(() => {
    load();
    const offA = onCell("recents", () => load());
    const offB = onCell("resume", () => {
      const ask = fromMagisk.current;
      fromMagisk.current = false;
      if (ask) setError(null);
      load(ask);
    });
    return () => {
      offA();
      offB();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (t: RecentTask) =>
    onPhone ? recentsCall({ cmd: "open", taskId: t.taskId }).catch((e) => toast((e as Error).message, true)) : toast(`Aprirei ${t.label}`);
  const close = async (t: RecentTask) => {
    setTasks((l) => l?.filter((x) => x.taskId !== t.taskId) ?? null);
    if (onPhone) await recentsCall({ cmd: "close", taskId: t.taskId }).catch((e) => (toast((e as Error).message, true), load()));
  };
  const closeAll = async () => {
    const all = tasks ?? [];
    setTasks([]);
    for (const t of all) if (onPhone) await recentsCall({ cmd: "close", taskId: t.taskId }).catch(() => {});
    toast("Chiuse tutte");
  };

  return (
    <>
      <ScreenHeader
        title="App aperte"
        meta={tasks ? (tasks.length === 1 ? "1 app aperta" : `${tasks.length} app aperte`) : "leggo…"}
        back={back}
        actions={<IconButton icon="refresh" label="Aggiorna" onClick={() => load()} />}
      />
      {error && root === "ok" && <div className="banner">{error}</div>}
      {root !== "ok" && (
        <div className="recent-root">
          <b>Per vedere le app aperte serve il root</b>
          <span>
            Lo usa solo un piccolo aiutante di Cell che elenca, apre e chiude le app. Magisk non lo chiede più da solo: si dà una volta, dentro Magisk.
          </span>
          <ol className="recent-root-steps">
            <li>
              Apri Magisk e vai nella scheda <b>Superuser</b>
            </li>
            <li>
              Tocca il tasto <b>+</b> in basso, cerca <b>Cell</b> e accendi l'interruttore
            </li>
            <li>Torna qui: si attiva da solo</li>
          </ol>
          <div className="recent-root-actions">
            <button className="btn primary" onClick={openMagisk}>
              Apri Magisk
            </button>
            <button className="btn" disabled={root === "waiting"} onClick={() => (setError(null), load(true))}>
              {root === "waiting" ? "Provo…" : "Riprova"}
            </button>
          </div>
          {error && <span className="recent-root-error">Non ancora: {error}</span>}
        </div>
      )}
      <main className="scroll recent-grid">
        <button className="recent-tile cockpit" onClick={() => go({ name: "sessions" })}>
          <span className="recent-thumb cockpit-thumb">
            <Icon name="agent" size={30} />
            <span>Cockpit</span>
          </span>
          <span className="recent-label">
            <span>Sessioni</span>
          </span>
        </button>
        {tasks?.map((t) => (
          <Tile key={t.taskId} t={t} thumb={thumbs.get(thumbKey(t))} open={() => open(t)} close={() => close(t)} />
        ))}
      </main>
      <div className="recent-footer">
        {!!tasks?.length && (
          <button className="btn" onClick={closeAll}>
            Chiudi tutte
          </button>
        )}
        {onPhone && root === "ok" && (
          <label className="check recent-replace">
            <input type="checkbox" checked={replace} onChange={(e) => toggleReplace(e.target.checked)} /> Swipe dal basso: solo ritorno al cockpit (niente app recenti di Android)
          </label>
        )}
      </div>
    </>
  );
}
