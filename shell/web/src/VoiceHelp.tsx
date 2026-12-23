// Perché qui non si può dettare, e come si rimedia. Il tasto del microfono c'è sempre: se manca qualcosa apre questo
// foglio invece di sparire. I browser danno il microfono solo alle pagine https, e chi trascrive è whisper.cpp sul Mac.
import { useCallback, useEffect, useState } from "react";
import { canRecord } from "./bridge";
import { copyText } from "./chat/copy";
import { hub } from "./hub";
import { Sheet, Skeleton, useRunner, useToast } from "./ui";

const OPEN = "cell:voice-help";
export const openVoiceHelp = () => void window.dispatchEvent(new Event(OPEN));
/** L'hub lo risponde quando mancano whisper.cpp o il modello (hub/server.ts). */
export const voiceMissing = (e: unknown) => e instanceof Error && /manca la dettatura/i.test(e.message);

const INSTALL = "cell install";

type State = Awaited<ReturnType<typeof hub.devices>>;

export function VoiceHelp() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(OPEN, on);
    return () => window.removeEventListener(OPEN, on);
  }, []);
  return open ? <Help onClose={() => setOpen(false)} /> : null;
}

function Help({ onClose }: { onClose: () => void }) {
  const run = useRunner();
  const toast = useToast();
  const [s, setS] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    await run(async () => setS(await hub.devices()));
    setBusy(false);
  }, [run]);
  useEffect(() => void load(), [load]);
  const https = s?.addresses.https;
  // La pagina https ha un altro indirizzo, quindi per il browser è un dispositivo nuovo: si porta dietro un codice
  const move = async () => {
    setBusy(true);
    await run(async () => {
      const { code } = await hub.deviceCode();
      location.href = `${https}/#pair=${code}`;
    });
    setBusy(false);
  };
  return (
    <Sheet title="Per dettare manca qualcosa" onClose={onClose}>
      <div className="vh">
        {!s && <Skeleton rows={2} kind="line" />}
        {s && !canRecord && !window.isSecureContext && (
          <section>
            <b>La pagina sicura</b>
            <p>I browser danno il microfono solo alle pagine in https, e questa è aperta in http.</p>
            {https ? (
              <>
                <button className="btn primary" disabled={busy} onClick={() => void move()}>
                  Apri la pagina in https
                </button>
                <p className="vh-small">Si collega da sola. Se hai Cell nella schermata Home, poi aggiungila di nuovo da lì.</p>
              </>
            ) : (
              <>
                <p>
                  Apri <a href="https://login.tailscale.com/admin/dns" target="_blank" rel="noreferrer">login.tailscale.com/admin/dns</a> e premi <b>Enable HTTPS</b>. Cell se ne accorge entro dieci minuti, o subito con <code>cell install</code> sul Mac.
                </p>
                <button className="btn" disabled={busy} onClick={() => void load()}>
                  Ricontrolla
                </button>
              </>
            )}
          </section>
        )}
        {s && !canRecord && window.isSecureContext && <p>Questo browser non dà il microfono alle pagine. Prova con Safari o Chrome.</p>}
        {s && !s.voice && (
          <section>
            <b>Chi trascrive, sul Mac</b>
            <p>La voce la trascrive whisper.cpp, sul Mac. Lo installa, col suo modello, questo comando nel terminale del Mac:</p>
            <pre>{INSTALL}</pre>
            <p className="vh-small">
              Se il comando <code>cell</code> non c'è, dalla cartella di Cell: <code>./install.sh</code>
            </p>
            <button className="btn" onClick={() => copyText(INSTALL) && toast("Copiato")}>
              Copia il comando
            </button>
          </section>
        )}
        {s && canRecord && s.voice && <p>Adesso c'è tutto: chiudi e tocca di nuovo il microfono.</p>}
      </div>
    </Sheet>
  );
}
