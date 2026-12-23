// Appunti condivisi col Mac nella Plancia (hub/clipboard.ts, lato telefono in Clip.java).
// - Widget "Appunti": stato, i due interruttori (spenti di base), invio degli appunti del telefono, pausa.
// - Avviso "Appunti nuovi · Invia al Mac" quando torni sulla Plancia dopo aver copiato in un'altra app: Android fa
//   leggere gli appunti solo a chi ha il focus, e noi lo riprendiamo ogni volta che torni alla home.
// - Sull'iPad (Safari) gli appunti si leggono e si scrivono solo dentro un tocco e con la pagina in https: "Invia" li
//   legge con navigator.clipboard, "Copia qui" prende l'ultima copia fatta sul Mac.
// - Widget "Dettatura": parli, il Mac trascrive (whisper) e il testo va negli appunti del Mac.
import { useEffect, useState } from "react";
import { canRecord, cell, onCell, onPhone } from "../bridge";
import { Icon } from "../icons";
import { isTablet } from "../platform";
import { useToast } from "../ui";
import { useDictation } from "../agenda/dictation";
import { useSharedPoll } from "./glance";
import type { WidgetProps } from "./widgets";

export type ClipState = {
  fromMac: boolean;
  toMac: boolean;
  status: "off" | "on" | "paused" | "denied" | "error";
  pausedUntil: number;
  last: { at: number; chars: number } | null;
  lastSkip: string | null;
  error: string | null;
};

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(d.error ?? `l'hub ha risposto ${r.status}`);
  return d;
}
const errText = (e: unknown) => (e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message);

export const clipApi = {
  settings: (patch: Partial<Pick<ClipState, "fromMac" | "toMac">> & { pauseMin?: number }) => post<ClipState>("/api/clip/settings", patch),
  toMac: (text: string) => post<{ ok: true }>("/api/clip", { text }),
};

// come si chiama il dispositivo che hai in mano, con la preposizione giusta
const DEV = isTablet ? { of: "dell'iPad", to: "all'iPad", from: "Dall'iPad" } : { of: "del telefono", to: "al telefono", from: "Dal telefono" };
const NEED_HTTPS = "Per gli appunti serve la pagina in https";

/** Il testo negli appunti di qui. Nel browser va chiamata dentro un tocco: Safari chiede "Incolla" e poi lo dà. */
async function readHere(): Promise<string> {
  if (onPhone) return cell.clipText();
  if (!navigator.clipboard?.readText) throw new Error(NEED_HTTPS);
  return navigator.clipboard.readText().catch(() => {
    throw new Error("Non ho letto gli appunti: tocca Invia e poi Incolla");
  });
}

/** Manda al Mac quello che c'è negli appunti di qui. */
export async function sendPhoneClip(): Promise<string> {
  const text = await readHere();
  if (!text.trim()) throw new Error(`Negli appunti ${DEV.of} non c'è testo${onPhone ? " (o è segnato come sensibile)" : ""}`);
  await clipApi.toMac(text);
  return text;
}

/**
 * L'ultima copia del Mac negli appunti di qui (iPad e browser; sul telefono ci pensa il servizio di Android).
 * Safari vuole che la scrittura parta nel tocco stesso: gli si dà subito la promessa del testo, non il testo.
 */
async function copyHere(): Promise<void> {
  if (!navigator.clipboard) throw new Error(NEED_HTTPS);
  let why: unknown = null;
  const text = fetch("/api/clip/latest").then(async (r) => {
    const d = (await r.json().catch(() => ({}))) as { text?: string; error?: string };
    if (!r.ok || typeof d.text !== "string") throw new Error(d.error ?? `l'hub ha risposto ${r.status}`);
    return d.text;
  });
  text.catch((e) => (why = e));
  try {
    if (typeof ClipboardItem === "undefined") await navigator.clipboard.writeText(await text);
    else await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
  } catch {
    // il motivo vero è quello dell'hub (spenti, in pausa, niente di recente), non "non permesso" del browser
    await text.catch(() => {});
    throw why ?? new Error("Il browser non mi ha lasciato scrivere negli appunti");
  }
}
/** per quanto l'hub tiene una copia (KEEP_MS in hub/clipboard.ts) */
const KEEP_MS = 2 * 60_000;

const ago = (t: number) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s} s fa` : s < 3600 ? `${Math.round(s / 60)} min fa` : `${Math.round(s / 3600)} h fa`;
};

export function ClipWidget() {
  const toast = useToast();
  const { data: st, error, refresh } = useSharedPoll<ClipState>("/api/clip/state", 5000);
  const set = (patch: Parameters<typeof clipApi.settings>[0]) =>
    void clipApi.settings(patch).then(
      () => refresh(),
      (e) => toast(errText(e), true),
    );
  const recent = !!st?.last && st.status === "on" && Date.now() - st.last.at < KEEP_MS;
  const status = !st
    ? (error ?? "…")
    : st.status === "off"
      ? "spenti"
      : st.status === "denied"
        ? "il Mac nega l'accesso agli appunti"
        : st.status === "paused"
          ? `in pausa fino alle ${new Date(st.pausedUntil).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}`
          : st.status === "error"
            ? (st.error ?? "errore")
            : st.last
              ? `ultima copia dal Mac ${ago(st.last.at)} · ${st.last.chars} caratteri`
              : "accesi: copia qualcosa sul Mac";
  return (
    <div className="dk-card wcl-clip">
      <span className="dk-card-head">
        <Icon name="copy" size={16} />
        <b>Appunti</b>
        <span className={`dk-card-more wcl-${st?.status ?? "off"}`}>{status}</span>
      </span>
      {/* nelle misure basse interruttori e pulsanti scorrono insieme sotto il titolo */}
      <div className="wcl-body">
        <div className="wcl-row">
          <button className={`ke-switch${st?.fromMac ? " on" : ""}`} role="switch" aria-checked={!!st?.fromMac} onClick={() => set({ fromMac: !st?.fromMac })}>
            <i />
            Dal Mac {DEV.to}
          </button>
          <button className={`ke-switch${st?.toMac ? " on" : ""}`} role="switch" aria-checked={!!st?.toMac} onClick={() => set({ toMac: !st?.toMac })}>
            <i />
            {DEV.from} al Mac
          </button>
        </div>
        <div className="wcl-row">
          <button
            className="chip"
            disabled={!st?.toMac}
            onClick={() =>
              void sendPhoneClip().then(
                (t) => toast(`Negli appunti del Mac (${t.length} caratteri)`),
                (e) => toast(errText(e), true),
              )
            }
          >
            <Icon name="send" size={13} /> Invia al Mac
          </button>
          {!onPhone && (
            <button
              className="chip"
              disabled={!recent}
              onClick={() =>
                void copyHere().then(
                  () => toast(`Negli appunti ${DEV.of}: incolla dove vuoi`),
                  (e) => toast(errText(e), true),
                )
              }
            >
              <Icon name="copy" size={13} /> Copia qui
            </button>
          )}
          {st && st.status !== "off" && (
            <button className="chip" onClick={() => set({ pauseMin: st.status === "paused" ? 0 : 10 })}>
              {st.status === "paused" ? "Riprendi" : "Pausa 10 min"}
            </button>
          )}
        </div>
        {st?.lastSkip && <small className="wcl-skip">Non condiviso: {st.lastSkip}</small>}
      </div>
    </div>
  );
}

/**
 * Il chip in alto che compare tornando sulla Plancia con appunti nuovi (copiati in un'altra app). Si fa vedere solo
 * se l'invio al Mac è acceso, mai per ciò che arriva dal Mac o è sensibile, e una volta sola per ogni copia.
 */
export function ClipOffer() {
  const toast = useToast();
  const { data: st } = useSharedPoll<ClipState>("/api/clip/state", 15_000);
  const [offer, setOffer] = useState<number | null>(null);
  useEffect(
    () =>
      onCell<{ ts?: number; fromMac?: boolean; sensitive?: boolean; text?: boolean }>("clipFocus", (i) => {
        if (!i.ts || i.fromMac || i.sensitive || !i.text) return;
        let seen = 0;
        try {
          seen = Number(localStorage.getItem("cell.clip.seen") ?? 0);
          localStorage.setItem("cell.clip.seen", String(i.ts));
        } catch {
          /* senza memoria si propone ogni volta: meglio che mai */
        }
        if (i.ts > seen && Date.now() - i.ts < 10 * 60_000) setOffer(i.ts);
      }),
    [],
  );
  useEffect(() => {
    if (!offer) return;
    const t = setTimeout(() => setOffer(null), 12_000);
    return () => clearTimeout(t);
  }, [offer]);
  if (!offer || !st?.toMac) return null;
  return (
    <button
      className="wcl-offer"
      onClick={() => {
        setOffer(null);
        void sendPhoneClip().then(
          (t) => toast(`Negli appunti del Mac (${t.length} caratteri)`),
          (e) => toast(errText(e), true),
        );
      }}
    >
      <Icon name="copy" size={16} />
      Appunti nuovi · <b>Invia al Mac</b>
    </button>
  );
}

/** Parli sul telefono, il Mac trascrive, il testo va negli appunti del Mac (e resta qui da rileggere). */
export function DictateWidget(p: WidgetProps) {
  const toast = useToast();
  const [last, setLast] = useState("");
  const dict = useDictation(
    (text) => {
      setLast(text);
      void clipApi.toMac(text).then(
        () => toast("Negli appunti del Mac: incollalo dove vuoi"),
        (e) => toast(errText(e), true),
      );
    },
    (m) => toast(m, true),
  );
  void p;
  return (
    <div className="dk-card wcl-dict">
      <button className={`wcl-mic ${dict.state}`} onClick={() => void dict.toggle()} aria-label={dict.state === "recording" ? "Fine: trascrivi" : "Detta"}>
        {dict.state === "transcribing" ? <i className="td-spin" /> : <Icon name={dict.state === "recording" ? "check" : "mic"} size={26} />}
      </button>
      <span className="wcl-dict-text">
        {dict.state === "recording" ? <b>Parla… {dict.secs}s</b> : dict.state === "transcribing" ? <b>Trascrivo sul Mac…</b> : <b>Dettatura</b>}
        <small>{last || (canRecord ? "Il testo finisce negli appunti del Mac" : "Da qui serve la pagina in https")}</small>
      </span>
    </div>
  );
}
