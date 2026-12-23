// Gli stati dei widget che prendono dati pubblici (glance.ts → usePublicJson): sto caricando, non è arrivato niente
// (cosa è successo e un tocco per riprovare), oppure dati buoni ma vecchi.
import { Icon } from "../../icons";
import "../../styles/w-sky.css";

/** Al posto dei dati che ancora non ci sono. */
export function PubWait({ what, error, loading, retry }: { what: string; error: string | null; loading: boolean; retry: () => void }) {
  if (!error) return <div className="dk-card wd-wait">{what}…</div>;
  return (
    <button className="dk-card wd-wait pb-wait" onClick={retry} aria-label={`${what}: ${error}. Riprova`}>
      <Icon name="refresh" size={18} className={loading ? "pb-spin" : ""} />
      <b>{what}</b>
      <small>{loading ? "riprovo…" : `${error} · tocca per riprovare`}</small>
    </button>
  );
}

const span = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min fa` : m < 1440 ? `${Math.round(m / 60)} h fa` : `${Math.round(m / 1440)} g fa`;
};
/** "2 h fa": solo se l'ultimo aggiornamento non è riuscito e i dati hanno più di mezz'ora. */
export function Old({ at, error }: { at: number; error: string | null }) {
  if (!error || !at || Date.now() - at < 30 * 60_000) return null;
  return (
    <small className="pb-old" title={error}>
      {span(Date.now() - at)}
    </small>
  );
}
