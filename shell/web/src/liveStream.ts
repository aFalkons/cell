// EventSource che si accorge delle connessioni morte. L'hub manda "beat" ogni 25 s su ogni stream
// (/api/stream, /api/media/stream, /api/push/stream): se per 70 s non arriva niente la connessione è appesa
// (il telefono la crede aperta, il Mac l'ha già chiusa: succede quando cambia la rete o il telefono dorme) ed
// EventSource da solo non se ne accorge mai, perché non scrive e aspetta soltanto. Allora la si chiude e se ne
// apre una nuova, come fa Watcher.java con setReadTimeout(70 s).
const QUIET_MS = 70_000;

/**
 * Lo stream è stato rifiutato: se è perché questo dispositivo non è più collegato (tolto dalle impostazioni, o scaduto)
 * si ricarica, e l'hub mostra la pagina per ricollegarlo. Al più una volta al minuto: mai un giro infinito.
 */
async function stillPaired() {
  const r = await fetch("/api/devices/me").catch(() => null);
  if (r?.status !== 401) return;
  const last = Number(sessionStorage.getItem("cell.unpaired") ?? 0);
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem("cell.unpaired", String(Date.now()));
  location.reload();
}

/** Apre lo stream; `wire` aggiunge i listener a ogni connessione nuova. Restituisce la funzione che lo chiude. */
export function liveStream(url: string, wire: (es: EventSource) => void): () => void {
  let es: EventSource | null = null;
  let last = 0;
  const alive = () => void (last = Date.now());
  const connect = () => {
    es?.close();
    es = new EventSource(url);
    alive();
    es.addEventListener("open", alive);
    es.addEventListener("beat", alive);
    // chiuso per sempre, non caduto: il browser non riprova da solo quando la risposta non è uno stream
    es.addEventListener("error", (e) => (e.target as EventSource).readyState === EventSource.CLOSED && void stillPaired());
    wire(es);
  };
  const check = () => {
    if (es && Date.now() - last > QUIET_MS) connect();
  };
  // tornando sul telefono (schermo acceso, app in primo piano) si controlla subito, senza aspettare il giro
  const onVisible = () => document.visibilityState === "visible" && check();
  connect();
  const timer = setInterval(check, 15_000);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
    es?.close();
    es = null;
  };
}
