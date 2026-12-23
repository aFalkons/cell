// Dispositivi (#/dispositivi): chi può entrare nell'hub (hub/access.ts). Da qui si collega un dispositivo nuovo, con un
// codice che vale cinque minuti, e si toglie uno perso: i suoi terminali e le sue notifiche si chiudono subito.
import { useCallback, useEffect, useState } from "react";
import { ago, hub, type Device } from "../hub";
import { Icon } from "../icons";
import { IconButton, ScreenHeader, Sheet, Skeleton, useRunner } from "../ui";
import "./Devices.css";

/** Il QR arriva dal Mac come righe di 0 e 1. */
function Qr({ rows }: { rows: string[] }) {
  const d = rows.flatMap((r, y) => [...r].map((c, x) => (c === "1" ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return (
    <svg className="dv-qr" viewBox={`0 0 ${rows.length} ${rows.length}`} shapeRendering="crispEdges" role="img" aria-label="QR per collegare il dispositivo">
      <rect width="100%" height="100%" fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

type Code = Awaited<ReturnType<typeof hub.deviceCode>>;

function AddDevice({ known, onDone, onClose }: { known: Set<string>; onDone: (name: string) => void; onClose: () => void }) {
  const run = useRunner();
  const [code, setCode] = useState<Code | null>(null);
  const [now, setNow] = useState(Date.now());
  const fresh = useCallback(() => void run(async () => setCode(await hub.deviceCode())), [run]);
  useEffect(fresh, [fresh]);
  // il conto alla rovescia, e ogni tanto uno sguardo: appena il dispositivo si collega il foglio si chiude da solo
  useEffect(() => {
    const t = setInterval(async () => {
      setNow(Date.now());
      const hit = (await hub.devices().catch(() => null))?.devices.find((d) => !known.has(d.id));
      if (hit) onDone(hit.name);
    }, 2000);
    return () => clearInterval(t);
  }, [known, onDone]);

  const left = code ? Math.min(300, Math.max(0, Math.ceil((code.until - now) / 1000))) : 0;
  const site = code?.addresses.https ?? code?.addresses.http;
  return (
    <Sheet title="Collega un dispositivo" onClose={onClose}>
      <div className="dv-add">
        {!code && <Skeleton rows={2} kind="line" />}
        {code && !site && <p>Sul Mac Tailscale non è attivo: gli altri dispositivi non possono raggiungerlo.</p>}
        {code && site && (
          <>
            {code.qr && left > 0 && <Qr rows={code.qr} />}
            <div className="dv-how">
              <p>Con Tailscale acceso sul dispositivo nuovo, inquadra il QR. Oppure apri</p>
              <b className="dv-site">{site}</b>
              <p>e scrivi il codice</p>
              <output className={`dv-code${left ? "" : " old"}`}>{`${code.code.slice(0, 4)}-${code.code.slice(4)}`}</output>
              {left ? (
                <p className="dv-left">
                  vale ancora {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}, una volta sola
                </p>
              ) : (
                <button className="btn" onClick={fresh}>
                  Scaduto, fanne un altro
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

function DeviceSheet({ d, reload, onClose }: { d: Device; reload: () => void; onClose: () => void }) {
  const run = useRunner();
  const [name, setName] = useState(d.name);
  const [sure, setSure] = useState(false);
  const rename = () => void run(async () => (await hub.renameDevice(d.id, name), reload(), onClose()));
  const remove = () =>
    void run(async () => {
      await hub.revokeDevice(d.id);
      if (d.me) return location.reload(); // l'hub mostra la pagina per ricollegarsi
      reload();
      onClose();
    }, d.me ? undefined : `${d.name} tolto`);
  return (
    <Sheet title={d.name} onClose={onClose}>
      <div className="dv-edit">
        <label>
          Nome
          <input className="setting-input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && rename()} />
        </label>
        {name.trim() && name !== d.name && (
          <button className="btn primary" onClick={rename}>
            Salva il nome
          </button>
        )}
        <p>
          Collegato il {new Date(d.createdAt).toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric" })}
          {d.ip && `, da ${d.ip}: da un altro indirizzo non entra`}.
        </p>
        {sure ? (
          <button className="btn danger" onClick={remove}>
            {d.me ? "Sì, scollega questo dispositivo" : "Sì, togli e chiudi subito"}
          </button>
        ) : (
          <button className="btn danger" onClick={() => setSure(true)}>
            {d.me ? "Scollega questo dispositivo" : "Togli il dispositivo"}
          </button>
        )}
      </div>
    </Sheet>
  );
}

export function Devices({ back }: { back: () => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof hub.devices>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Device | null>(null);
  const [known, setKnown] = useState(new Set<string>());
  const run = useRunner();
  const load = useCallback(
    () =>
      void hub.devices().then(
        (d) => (setData(d), setError(null)),
        (e) => setError((e as Error).message),
      ),
    [],
  );
  useEffect(load, [load]);
  const done = useCallback((name: string) => (setAdding(false), load(), void run(async () => {}, `${name} collegato`)), [load, run]);

  return (
    <>
      <ScreenHeader
        title="Dispositivi"
        meta="chi può entrare nel Mac"
        back={back}
        actions={
          <IconButton
            icon="plus"
            label="Collega un dispositivo"
            accent
            onClick={() => {
              setKnown(new Set(data?.devices.map((d) => d.id)));
              setAdding(true);
            }}
          />
        }
      />
      {error && <div className="banner">{error}</div>}
      <main className="scroll files">
        {!data && !error && <Skeleton rows={3} kind="file" />}
        {data?.devices.map((d) => (
          <button key={d.id} className="file-row port-row" onClick={() => setOpen(d)}>
            <Icon name={/mac|browser/i.test(d.name) ? "monitor" : "phone"} size={20} className="file-icon" />
            <span className="port-text">
              <b>{d.name}</b>
              <small>{d.me ? "questo dispositivo" : d.online ? "collegato ora" : `visto ${ago(new Date(d.lastSeen).toISOString())} fa`}</small>
            </span>
            {d.online && <i className="dv-on" aria-hidden />}
            <Icon name="right" size={16} className="file-icon" />
          </button>
        ))}
        {data && (
          <p className="dv-note">
            Chi è in questo elenco può fare tutto quello che fai tu: scrivere agli agenti, aprire terminali, leggere i progetti. Togli subito un dispositivo perso o
            che non riconosci.
          </p>
        )}
        {data?.lan && <p className="dv-note warn">L'hub è aperto anche alla rete locale (HUB_LAN=1), dove chi è collegato alla stessa Wi-Fi può leggere il traffico.</p>}
      </main>
      {adding && <AddDevice known={known} onDone={done} onClose={() => setAdding(false)} />}
      {open && <DeviceSheet d={open} reload={load} onClose={() => setOpen(null)} />}
    </>
  );
}
