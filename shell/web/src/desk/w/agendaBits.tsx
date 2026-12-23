// Pezzi dell'agenda in comune fra la card Oggi e i widget Mese e Prossimo impegno.
import { useEffect } from "react";
import { onCell } from "../../bridge";
import { ItemSheet } from "../../agenda/ItemSheet";
import { agendaStore } from "../../agenda/store";
import type { Item, Kind, Occurrence } from "../../agenda/core";
import { useToast } from "../../ui";
import "../../styles/agenda.css";

/** La copia dell'agenda si allinea col Mac all'apertura, ogni tanto e quando si torna sull'app. */
export function useAgendaSync() {
  useEffect(() => {
    const sync = () => document.visibilityState === "visible" && void agendaStore.sync();
    sync();
    const poll = setInterval(sync, 30_000);
    const off = onCell("resume", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearInterval(poll);
      off();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
}

/** Cosa c'è da aprire: una voce (o una sua volta) oppure una nuova, di questo tipo e in questo giorno. */
export type OpenItem = { item?: Item; occ?: Occurrence; kind?: Kind; day: string };

/** La scheda di sempre, sopra la Plancia. */
export function AgendaSheet({ open, onClose }: { open: OpenItem; onClose: () => void }) {
  const toast = useToast();
  return <ItemSheet item={open.item} occ={open.occ} day={open.day} kind={open.kind ?? "task"} onClose={onClose} onSaved={(m) => toast(m)} />;
}

/** Una voce senza giorno non ha una "volta" vera: si apre la voce e basta. */
export const openOcc = (o: Occurrence, day: string): OpenItem => ({ item: o.item, occ: o.key || o.item.start ? o : undefined, day });
