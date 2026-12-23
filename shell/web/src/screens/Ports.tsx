// I server accesi sul Mac, di un progetto o di tutti: i siti (toccandoli si aprono qui, tramite il proxy dell'hub) e i
// servizi senza una pagina da vedere, uno per riga anche quando aprono parecchie porte.
import { useEffect, useState } from "react";
import type { View } from "../App";
import { cell, onPhone } from "../bridge";
import { ago, hub, useInventory, type Port } from "../hub";
import { Icon } from "../icons";
import { IconButton, ScreenHeader, Skeleton, useRunner } from "../ui";

/** L'indirizzo del proxy: in https da una pagina https (l'iPad), dove Safari non apre un iframe http. */
export const previewUrl = (r: { proxyPort: number; tlsPort?: number | null }) =>
  location.protocol === "https:" && r.tlsPort ? `https://${location.hostname}:${r.tlsPort}/` : `http://${location.hostname}:${r.proxyPort}/`;

/** Il sito può fare il sito, ma non portare via la pagina di Cell che lo contiene (niente allow-top-navigation). */
export const SITE_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock";

function Preview({ port, back }: { port: number; back: () => void }) {
  const run = useRunner();
  const [url, setUrl] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  useEffect(() => {
    run(async () => {
      setUrl(previewUrl(await hub.preview(port)));
    });
  }, [port]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <ScreenHeader
        back={back}
        title={`Porta ${port}`}
        meta={url ?? "apro…"}
        actions={
          <>
            <IconButton icon="refresh" label="Ricarica" onClick={() => setKey((k) => k + 1)} />
            {url && <IconButton icon="external" label="Apri nel browser" onClick={() => window.open(url, "_blank", "noopener")} />}
          </>
        }
      />
      {url && <iframe key={key} className="preview-frame" sandbox={SITE_SANDBOX} src={url} title={`porta ${port}`} />}
    </>
  );
}

/** La cartella da cui gira il server, dentro il progetto: "apps/trainer-web" → "trainer-web". */
const appName = (p: Port) => p.app?.split("/").pop() || null;
/** Il nome di un server: il titolo della sua pagina, la sua cartella, o la porta. */
export const siteName = (p: Port) => p.title || appName(p) || `:${p.port}`;
/** Sotto il nome: la porta e la sua cartella (o il programma, se gira dalla radice del progetto). */
export const siteAbout = (p: Port) => [`:${p.port}`, p.title ? (appName(p) ?? p.command) : p.command].filter((x) => x !== siteName(p)).join(" · ");

const OLD_MS = 2 * 86_400_000;
/** "acceso da 2h", "acceso dal 4 dic"; in evidenza se è lì da giorni: spesso è un server dimenticato. */
function Since({ since }: { since?: string | null }) {
  if (!since) return null;
  const t = ago(since);
  return <span className={`port-since${Date.now() - Date.parse(since) > OLD_MS ? " old" : ""}`}>{/^\d+[smhg]$/.test(t) ? `acceso da ${t}` : `acceso dal ${t}`}</span>;
}

/** Un sito acceso: il nome vero, la porta, da quanto gira. */
function SiteRow({ p, onPick }: { p: Port; onPick: () => void }) {
  return (
    <button className="file-row port-row" onClick={onPick}>
      <Icon name="globe" size={20} className="file-icon" />
      <span className="port-text">
        <b>{siteName(p)}</b>
        <small>{siteAbout(p)}</small>
      </span>
      <Since since={p.since} />
      <Icon name="right" size={16} className="file-icon" />
    </button>
  );
}

/** Un processo senza una pagina da vedere (un'API, un worker): una riga sola anche se apre parecchie porte. */
function ServiceRow({ list }: { list: Port[] }) {
  const p = list[0];
  const more = list.length - 1;
  return (
    <div className="file-row port-row quiet">
      <Icon name="cpu" size={20} className="file-icon" />
      <span className="port-text">
        <b>{appName(p) ?? p.command}</b>
        <small>
          :{p.port}
          {more > 0 && ` e ${more === 1 ? "un'altra porta" : `altre ${more} porte`} dello stesso programma`}
        </small>
      </span>
      <Since since={p.since} />
    </div>
  );
}

/**
 * Siti e servizi di un progetto. Un servizio è una cartella: Wrangler, per esempio, da solo apre sette porte. Le porte
 * senza pagina che partono dalla cartella di un sito sono roba sua (debugger, aggiornamento dal vivo) e non si elencano.
 */
function split(ports: Port[]): { sites: Port[]; services: Port[][] } {
  const sites = ports.filter((p) => p.web);
  const services = new Map<string, Port[]>();
  for (const p of ports) {
    if (p.web || sites.some((s) => s.app === p.app)) continue;
    const key = p.app ?? "";
    services.set(key, [...(services.get(key) ?? []), p]);
  }
  return { sites, services: [...services.values()] };
}
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const countOf = ({ sites, services }: ReturnType<typeof split>) =>
  [sites.length ? count(sites.length, "sito", "siti") : "", services.length ? count(services.length, "servizio", "servizi") : ""].filter(Boolean).join(" · ");

/** Apre il sito di una porta: sul telefono in una WebView a parte (in un iframe avrebbe accesso al ponte CellNative). */
export function usePreview(openInline?: (port: number) => void) {
  const run = useRunner();
  return (port: number) => {
    if (!onPhone && openInline) return openInline(port);
    run(async () => {
      const url = previewUrl(await hub.preview(port));
      if (!onPhone) return void window.open(url, "_blank", "noopener");
      if (!cell.openPreview(url, `Porta ${port}`)) throw new Error("Aggiorna l'app del telefono per l'anteprima");
    });
  };
}

/** projectId: solo i server di quel progetto (ci si arriva da lì); senza, quelli di tutto il Mac per progetto. */
export function Ports({ back, go, projectId }: { back: () => void; go: (v: View) => void; projectId?: string }) {
  const [ports, setPorts] = useState<Port[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const { inv } = useInventory();
  const load = () =>
    hub.ports().then(
      (r) => {
        setPorts(r.ports);
        setError(null);
      },
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    load();
  }, []);
  const pick = usePreview(setOpen);
  if (open) return <Preview port={open} back={() => setOpen(null)} />;

  const name = projectId ? (inv?.projects.find((p) => p.id === projectId)?.name ?? "questo progetto") : "";
  const mine = ports?.filter((p) => (projectId ? p.projectId === projectId : p.projectId)) ?? [];
  const projects = [...new Set(mine.map((p) => p.projectId!))].map((id) => {
    const list = mine.filter((p) => p.projectId === id);
    return { id, name: list[0].folder ?? "Progetto", ...split(list) };
  });
  // prima chi ha un sito da vedere
  projects.sort((a, b) => Number(!a.sites.length) - Number(!b.sites.length));
  const others = projectId ? [] : (ports?.filter((p) => !p.projectId) ?? []);
  const total = { sites: projects.flatMap((p) => p.sites), services: projects.flatMap((p) => p.services) };
  return (
    <>
      <ScreenHeader
        back={back}
        title={projectId ? `Server di ${name}` : "Server accesi sul Mac"}
        meta={ports ? countOf(total) || "nessuno acceso" : "guardo sul Mac…"}
        actions={<IconButton icon="refresh" label="Aggiorna" onClick={load} />}
      />
      {error && <div className="banner">{error}</div>}
      <main className="scroll files">
        {!ports && !error && <Skeleton rows={4} kind="file" />}
        {ports && !projects.length && <p className="empty">{projectId ? `Nessun server acceso in ${name}.` : "Nessun progetto ha un server acceso."}</p>}
        {projects.map((g) => (
          <section key={g.id} className="port-group">
            {!projectId && <div className="group-name pad">{g.name}</div>}
            {g.sites.map((p) => (
              <SiteRow key={p.port} p={p} onPick={() => pick(p.port)} />
            ))}
            {projectId && g.services.length > 0 && <div className="group-name pad">Senza una pagina da vedere</div>}
            {g.services.map((list) => (
              <ServiceRow key={list[0].port} list={list} />
            ))}
          </section>
        ))}
        {projectId && ports && (
          <button className="btn port-all" onClick={() => go({ name: "ports" })}>
            Tutti i server del Mac
          </button>
        )}
        {others.length > 0 && (
          <details className="port-others">
            <summary>Altri programmi del Mac · {others.length}</summary>
            <p>App e script fuori dai tuoi progetti che tengono aperta una porta.</p>
            {others.map((p) => (
              <button key={p.port} className="file-row port-row quiet" onClick={() => pick(p.port)}>
                <Icon name="cpu" size={20} className="file-icon" />
                <span className="port-text">
                  <b>{p.folder && p.folder !== "Data" ? p.folder : p.command}</b>
                  <small>
                    :{p.port} · {p.command}
                  </small>
                </span>
                <Since since={p.since} />
              </button>
            ))}
          </details>
        )}
      </main>
    </>
  );
}
