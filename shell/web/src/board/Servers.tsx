// I server del progetto aperto nella Plancia: le porte aperte sul Mac da processi nella sua cartella che servono una
// pagina (hub listPorts; API, debugger e porte interne restano nella schermata dei server). Ognuno è una card dopo i terminali, con il sito dal vivo in piccolo; toccandola il sito
// si apre nella vista divisa. Passa dal proxy dell'hub (project.ts openPreview): funziona anche per i server che
// ascoltano solo su localhost.
// Sul telefono niente iframe: il sito avrebbe accesso al ponte CellNative, quindi si apre in una WebView a parte
// (screens/Ports.tsx, usePreview).
import { useEffect, useState } from "react";
import { onPhone } from "../bridge";
import { hub, type Port } from "../hub";
import { Icon } from "../icons";
import { previewUrl, SITE_SANDBOX, siteAbout, siteName, usePreview } from "../screens/Ports";

const POLL_MS = 20_000;

/** I server del progetto, riletti finché la Plancia lo mostra. */
export function useProjectPorts(projectId: string | null, paused: boolean): Port[] {
  const [ports, setPorts] = useState<Port[]>([]);
  useEffect(() => {
    if (!projectId || paused) return;
    let alive = true;
    // se il Mac non risponde restano quelli di prima: la Plancia dice già "Mac non raggiungibile"
    const load = () => hub.ports().then((r) => alive && setPorts(r.ports), () => {});
    void load();
    const t = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [projectId, paused]);
  return projectId ? ports.filter((p) => p.projectId === projectId && p.web) : [];
}

type Site = { port: number; url: string | null; error: string | null };
/** L'indirizzo del proxy di una porta (null: non serve). `again` lo richiede di nuovo: dopo mezz'ora si chiude. */
function useSite(port: number | null, again = 0): Site | null {
  const [site, setSite] = useState<Site | null>(null);
  useEffect(() => {
    if (port == null) return;
    let alive = true;
    hub.preview(port).then(
      (r) => alive && setSite({ port, url: previewUrl(r), error: null }),
      (e) => alive && setSite({ port, url: null, error: e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message }),
    );
    return () => {
      alive = false;
    };
  }, [port, again]);
  return site && site.port === port ? site : null;
}
/** Safari non mostra un iframe http dentro una pagina https (l'hub senza certificato Tailscale) */
const blocked = (url: string) => location.protocol === "https:" && url.startsWith("http:");

/** Un server del progetto: la porta, cosa lo fa girare, e (non sul telefono) il sito dal vivo in piccolo. */
export function ServerCard({ p, thumb, onOpen }: { p: Port; thumb: boolean; onOpen: () => void }) {
  const site = useSite(thumb && !onPhone ? p.port : null);
  return (
    <button className="bd-card bd-filecard bd-webcard st-file" onClick={onOpen} aria-label={`Server ${siteName(p)}, porta ${p.port}`}>
      <span className="bd-agent-head">
        <span className="bd-file-mark">
          <Icon name="globe" size={22} />
        </span>
        <b className="bd-agent-name">Server</b>
      </span>
      <span className="bd-headline">{siteName(p)}</span>
      <span className="bd-said">{siteAbout(p)}</span>
      {site?.url && !blocked(site.url) && (
        <span className="bd-web-thumb" aria-hidden>
          <iframe sandbox="allow-scripts allow-same-origin" src={site.url} title="" tabIndex={-1} loading="lazy" scrolling="no" />
        </span>
      )}
    </button>
  );
}

/** Il sito vero nella vista divisa: ricarica, e aprirlo in una scheda del browser. */
export function WebPane({ p }: { p: Port }) {
  const [again, setAgain] = useState(0);
  const openOnPhone = usePreview();
  const site = useSite(onPhone ? null : p.port, again);
  const url = site?.url ?? null;
  return (
    <section className="sp-file sp-web" aria-label={`Server ${siteName(p)}`}>
      <div className="sp-file-bar">
        <span className="sp-file-name">
          <b>{siteName(p)}</b>
          <small>{siteAbout(p)}</small>
        </span>
        {!onPhone && (
          <button className="icon-btn small" onClick={() => setAgain((n) => n + 1)} aria-label="Ricarica il sito">
            <Icon name="refresh" size={16} />
          </button>
        )}
        {url && (
          <a className="icon-btn small" href={url} target="_blank" rel="noreferrer" aria-label="Apri in una scheda del browser">
            <Icon name="external" size={16} />
          </a>
        )}
      </div>
      {site?.error && <div className="banner">{site.error}</div>}
      {onPhone ? (
        // scorrendo le card della vista divisa ci si può arrivare: qui resta il tasto, il sito si apre a parte
        <div className="empty">
          <button className="btn primary" onClick={() => openOnPhone(p.port)}>
            Apri il sito
          </button>
        </div>
      ) : (
        !site && <p className="empty">Apro il sito…</p>
      )}
      {url &&
        (blocked(url) ? (
          <p className="empty">Da una pagina https il sito non si può mostrare qui: aprilo in una scheda con il tasto in alto.</p>
        ) : (
          <iframe key={`${url}#${again}`} className="sp-web-frame" sandbox={SITE_SANDBOX} src={url} title={siteName(p)} />
        ))}
    </section>
  );
}
