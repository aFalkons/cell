import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { cell, onCell, onPhone, type Battery } from "./bridge";
import { InventoryContext, useInventoryStream } from "./hub";
import { Agenda } from "./agenda/Agenda";
import { Diary } from "./agenda/Diary";
import { Desk, showOnDesk } from "./desk/Desk";
import { setTalkNav, talkScreen, TalkPanel } from "./desk/Talk";
import type { NavTo } from "./desk/talkChannel";
import { sendToComposer } from "./chat/draft";
import { Apps } from "./screens/Apps";
import { Files } from "./screens/Files";
import { Git } from "./screens/Git";
import { Find } from "./screens/Find";
import { Ports } from "./screens/Ports";
import { RecentApps } from "./screens/RecentApps";
import { Project } from "./screens/Project";
import { Sessions } from "./screens/Sessions";
import { SessionView } from "./screens/SessionView";
import { Settings } from "./screens/Settings";
import { Appearance } from "./screens/Appearance";
import { Devices } from "./screens/Devices";
import { AppearanceContext, useAppearanceState } from "./appearance";
import { VoiceHelp } from "./VoiceHelp";
import { closeAllLayers, closeTopLayer, ToastProvider } from "./ui";
import { isTablet, useFormFactor } from "./platform";
import { readLandscape, setPlanciaClosed, useLandscape } from "./board/Board";
import { Icon } from "./icons";
import { Crash } from "./Crash";

export type View =
  | { name: "sessions" }
  | { name: "apps" }
  | { name: "session"; id: string }
  | { name: "project"; projectId: string }
  | { name: "files"; projectId: string; dir?: string; file?: string }
  | { name: "changes"; projectId: string }
  | { name: "ports"; projectId?: string }
  | { name: "find"; project?: string }
  | { name: "settings" }
  | { name: "appearance" }
  | { name: "devices" }
  | { name: "recents" }
  | { name: "agenda"; date?: string }
  | { name: "diary"; date?: string };

// Ogni schermata ha il suo indirizzo: serve ai link delle notifiche (#/s/<id>), alle prove e al tasto Indietro.
// #/  #/s/<id>  #/p/<id>  #/p/<id>/files?dir=…&file=…  #/p/<id>/changes  #/p/<id>/ports  #/ports  #/find?project=…  #/apps  #/settings  #/aspetto  #/dispositivi  #/recenti  #/agenda[/AAAA-MM-GG]  #/diario[/AAAA-MM-GG]
// (#/files/<id> e #/changes/<id> sono i vecchi indirizzi: valgono ancora.)
export function fromHash(h = location.hash): View {
  const [path, qs = ""] = h.replace(/^#/, "").split("?");
  const q = new URLSearchParams(qs);
  const s = path.match(/^\/s\/([\w-]+)/);
  if (s) return { name: "session", id: s[1] };
  const p = path.match(/^\/(?:p\/([\w-]+)\/(files|changes)|(files|changes)\/([\w-]+))\/?$/);
  if (p) {
    const projectId = p[1] ?? p[4];
    return (p[2] ?? p[3]) === "files" ? { name: "files", projectId, dir: q.get("dir") || undefined, file: q.get("file") || undefined } : { name: "changes", projectId };
  }
  const srv = path.match(/^\/p\/([\w-]+)\/ports\/?$/);
  if (srv) return { name: "ports", projectId: srv[1] };
  const proj = path.match(/^\/p\/([\w-]+)\/?$/);
  if (proj) return { name: "project", projectId: proj[1] };
  if (path === "/apps") return { name: "apps" };
  if (path === "/ports") return { name: "ports" };
  if (path === "/settings") return { name: "settings" };
  if (path === "/aspetto") return { name: "appearance" };
  if (path === "/dispositivi") return { name: "devices" };
  if (path === "/recenti") return { name: "recents" };
  const ag = path.match(/^\/agenda(?:\/(\d{4}-\d{2}-\d{2}))?\/?$/);
  if (ag) return { name: "agenda", date: ag[1] };
  const dy = path.match(/^\/diario(?:\/(\d{4}-\d{2}-\d{2}))?\/?$/);
  if (dy) return { name: "diary", date: dy[1] };
  if (path === "/find") return { name: "find", project: q.get("project") || undefined };
  return { name: "sessions" };
}

export function toHash(v: View): string {
  const qs = (o: Record<string, string | undefined>) => {
    const q = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString();
    return q ? `?${q}` : "";
  };
  switch (v.name) {
    case "sessions":
      return "#/";
    case "session":
      return `#/s/${v.id}`;
    case "project":
      return `#/p/${v.projectId}`;
    case "files":
      return `#/p/${v.projectId}/files${qs({ dir: v.dir, file: v.file })}`;
    case "changes":
      return `#/p/${v.projectId}/changes`;
    case "ports":
      return v.projectId ? `#/p/${v.projectId}/ports` : "#/ports";
    case "appearance":
      return "#/aspetto";
    case "devices":
      return "#/dispositivi";
    case "recents":
      return "#/recenti";
    case "agenda":
      return v.date ? `#/agenda/${v.date}` : "#/agenda";
    case "diary":
      return v.date ? `#/diario/${v.date}` : "#/diario";
    case "find":
      return `#/find${qs({ project: v.project })}`;
    default:
      return `#/${v.name}`;
  }
}

/** La schermata in parole, per Parla. */
function screenName(v: View, title?: string): string {
  switch (v.name) {
    case "session":
      return title ? `la chat di «${title}»` : "la chat di un agente";
    case "sessions":
      return "l'elenco delle sessioni";
    case "project":
      return "la pagina di un progetto";
    case "files":
      return "i file di un progetto";
    case "changes":
      return "le modifiche di un progetto";
    case "ports":
      return "i server accesi";
    case "find":
      return "la ricerca nei prompt";
    case "settings":
      return "le impostazioni";
    case "appearance":
      return "l'aspetto dell'app";
    case "devices":
      return "i dispositivi collegati";
    case "recents":
      return "le app aperte sul Mac";
    case "agenda":
      return v.date ? `l'agenda del ${v.date}` : "l'agenda";
    case "diary":
      return "il diario";
    default:
      return v.name;
  }
}

/** Dove porta Indietro quando la pila è vuota (per esempio dopo un link da una notifica). */
function parentOf(v: View): View {
  if (v.name === "files" && v.file) return { name: "files", projectId: v.projectId, dir: v.dir };
  if (v.name === "files" && v.dir) return { name: "files", projectId: v.projectId, dir: v.dir.split("/").slice(0, -1).join("/") || undefined };
  if (v.name === "files" || v.name === "changes" || (v.name === "ports" && v.projectId)) return { name: "project", projectId: v.projectId! };
  if (v.name === "agenda" && v.date) return { name: "agenda" };
  if (v.name === "diary") return { name: "agenda", date: v.date };
  return { name: "sessions" };
}

/** Quanti passi abbiamo messo noi nella cronologia sopra la lista: Indietro torna indietro solo dentro questi. */
const depth = () => (history.state as { depth?: number } | null)?.depth ?? 0;

function useNow(stepMs = 1000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), stepMs);
    return () => clearInterval(t);
  }, [stepMs]);
  return now;
}

function useBattery() {
  const [b, setB] = useState<Battery>(() => cell.battery());
  useEffect(() => onCell<Battery>("battery", setB), []);
  return b;
}

export const time = (d: Date) => d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });

/** iPad in orizzontale con la Plancia chiusa (voce "Sessioni" della barra): un tocco la riapre, senza girarlo. */
function PlanciaChip() {
  const ff = useFormFactor();
  const open = useLandscape();
  if (open || (ff !== "tablet-landscape" && ff !== "wide-short")) return null;
  return (
    <button className="plancia-chip" onClick={() => setPlanciaClosed(false)}>
      <Icon name="grid" size={14} />
      Plancia
    </button>
  );
}

function StatusBar({ now, battery, mac }: { now: Date; battery: Battery; mac: "on" | "off" | "wait" }) {
  return (
    <header className="status">
      {/* sull'iPad l'ora la mostra già iOS; la batteria la sa solo l'app Android */}
      <span>{isTablet ? <PlanciaChip /> : time(now)}</span>
      <span className="status-right">
        <span className={`mac mac-${mac}`} aria-label={mac === "on" ? "Mac collegato" : mac === "off" ? "Mac non raggiungibile" : "Mi collego al Mac"}>
          <span className="mac-dot" />
          Mac
        </span>
        {onPhone && <span className="battery" aria-label={`batteria ${battery.level}%`}>
          {battery.charging && <span className="bolt">⚡</span>}
          {battery.level}%
          <span className="cell-icon">
            <span style={{ width: `${battery.level}%` }} />
          </span>
        </span>}
      </span>
    </header>
  );
}

/**
 * Cambio di schermata con una View Transition (avanti: entra da destra; indietro: da sinistra).
 * Si anima la fotografia della pagina, non i contenitori: così i fogli (position: fixed) restano fermi.
 * Senza supporto o con "riduci animazioni" il cambio è immediato.
 */
function animate(dir: "forward" | "back", update: () => void) {
  type Transition = { ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void> };
  const doc = document as Document & { startViewTransition?: (cb: () => void) => Transition };
  const still = document.documentElement.dataset.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc.startViewTransition || still) return update();
  document.documentElement.dataset.nav = dir;
  const t = doc.startViewTransition(() => flushSync(update));
  // Una navigazione nuova salta l'animazione in corso (l'aggiornamento avviene comunque): non è un errore
  for (const p of [t.ready, t.finished, t.updateCallbackDone]) p.catch(() => {});
}

export function App() {
  const now = useNow();
  const battery = useBattery();
  const inventory = useInventoryStream();
  const appearance = useAppearanceState();
  const [view, setViewState] = useState<View>(fromHash);

  /** Va avanti di una schermata: Indietro ci riporterà qui. */
  const go = (v: View) => {
    const hash = toHash(v);
    animate("forward", () => {
      if (hash !== location.hash) history.pushState({ depth: depth() + 1 }, "", hash);
      setViewState(v);
    });
  };

  /** Indietro (tasto di Android, gesto o ‹): chiude il foglio aperto, poi torna alla schermata precedente.
   *  Dalla lista non fa niente: la home di un telefono non si chiude. */
  const back = () => {
    if (closeTopLayer()) return;
    const here = fromHash();
    if (here.name === "sessions") return;
    if (depth() > 0) return history.back();
    const up = parentOf(here);
    animate("back", () => {
      history.replaceState({ depth: 0 }, "", toHash(up));
      setViewState(up);
    });
  };

  /** Home: lista delle sessioni, fogli chiusi, pila azzerata. */
  const home = () => {
    closeAllLayers();
    history.replaceState({ depth: 0 }, "", "#/");
    setViewState({ name: "sessions" });
  };

  /** App aperte con la pila azzerata (Indietro → lista). Il nativo ora manda sempre cell:home, anche dalle altre app:
   *  qui si arriva da cell:recents solo se un giorno torna a mandarlo. */
  const recents = () => {
    closeAllLayers();
    history.replaceState({ depth: 0 }, "", "#/recenti");
    setViewState({ name: "recents" });
  };

  // Cronologia (history.back) e indirizzi cambiati da fuori (link di una notifica): si segue l'indirizzo.
  // popstate e hashchange arrivano tutti e due per lo stesso passo: si anima solo se la schermata cambia davvero.
  const shown = useRef(toHash(view));
  shown.current = toHash(view);
  useEffect(() => {
    const follow = (e: Event) => {
      const next = fromHash();
      if (toHash(next) === shown.current) return;
      animate(e.type === "popstate" ? "back" : "forward", () => setViewState(next));
    };
    window.addEventListener("popstate", follow);
    window.addEventListener("hashchange", follow);
    return () => {
      window.removeEventListener("popstate", follow);
      window.removeEventListener("hashchange", follow);
    };
  }, []);

  // Parla porta lo schermo dove dici: una sezione della Plancia (che si riapre se l'avevi chiusa) o una schermata
  // (la Plancia si chiude per lasciarla vedere). In verticale la Plancia non c'è: si va alla schermata più vicina.
  const landscape = useLandscape();
  setTalkNav((to: NavTo) => {
    if ("plancia" in to) {
      if (readLandscape()) {
        setPlanciaClosed(false);
        showOnDesk({ section: to.plancia, agent: to.agent, page: to.page });
      } else if (to.plancia === "agents") go(to.agent ? { name: "session", id: to.agent } : { name: "sessions" });
      else if (to.plancia === "today") go({ name: "agenda" });
      return;
    }
    const v = to.view as unknown as View;
    closeAllLayers();
    if (readLandscape()) setPlanciaClosed(true);
    if (toHash(v) !== location.hash) go(v);
    if (to.type && v.name === "session") sendToComposer(v.id, to.type, "type");
  });
  // fuori dalla Plancia, Parla sa che schermata hai davanti
  const sessionTitle = view.name === "session" ? inventory.inv?.sessions.find((s) => s.id === view.id)?.title : undefined;
  useEffect(() => {
    if (!landscape) talkScreen(screenName(view, sessionTitle));
  }, [landscape, view, sessionTitle]);

  // Le funzioni cambiano a ogni render: gli ascoltatori di Android leggono sempre l'ultima
  const nav = useRef({ back, home, recents });
  nav.current = { back, home, recents };
  useEffect(() => {
    const offBack = onCell("back", () => nav.current.back());
    const offHome = onCell("home", () => nav.current.home());
    const offRecents = onCell("recents", () => nav.current.recents());
    return () => {
      offBack();
      offHome();
      offRecents();
    };
  }, []);

  return (
    <AppearanceContext.Provider value={appearance}>
      <ToastProvider>
        <InventoryContext.Provider value={inventory}>
          <div className="shell">
            <StatusBar now={now} battery={battery} mac={inventory.connected && inventory.inv ? "on" : inventory.inv || inventory.error ? "off" : "wait"} />
            {view.name === "sessions" && <Sessions go={go} />}
            {view.name === "apps" && <Apps back={back} />}
            {view.name === "session" && <SessionView id={view.id} back={back} go={go} />}
            {view.name === "project" && <Project projectId={view.projectId} go={go} back={back} />}
            {view.name === "files" && <Files projectId={view.projectId} dir={view.dir ?? ""} file={view.file ?? null} go={go} back={back} />}
            {view.name === "changes" && <Git projectId={view.projectId} go={go} back={back} />}
            {view.name === "ports" && <Ports key={view.projectId ?? ""} projectId={view.projectId} go={go} back={back} />}
            {view.name === "find" && <Find back={back} go={go} project={view.project} />}
            {view.name === "settings" && <Settings back={back} onAppearance={() => go({ name: "appearance" })} onDevices={() => go({ name: "devices" })} />}
            {view.name === "appearance" && <Appearance back={back} />}
            {view.name === "devices" && <Devices back={back} />}
            {view.name === "recents" && <RecentApps back={back} go={go} />}
            {view.name === "agenda" && <Agenda date={view.date} back={back} go={go} />}
            {view.name === "diary" && <Diary date={view.date} back={back} go={go} />}
            {/* girando il telefono: la Plancia (Home, Agenti, Tasti, Musica, Oggi), copre tutto, solo in orizzontale */}
            <Crash where="Plancia" overlay>
              <Desk go={go} />
            </Crash>
            {!landscape && <TalkPanel floating />}
            <VoiceHelp />
          </div>
        </InventoryContext.Provider>
      </ToastProvider>
    </AppearanceContext.Provider>
  );
}
