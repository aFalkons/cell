// Dove mettere le voci nella griglia a ore: quelle che si sovrappongono si dividono la larghezza in colonne,
// come in Google Calendar. Calcolo puro (lo provano i test dell'hub).
import { dayOf, minuteOfDay, type Occurrence } from "./core";

export type Placed = {
  o: Occurrence;
  /** minuti dall'inizio del giorno */
  top: number;
  /** minuti di altezza (mai meno di `minHeight`, così si legge e si tocca) */
  height: number;
  col: number;
  cols: number;
};

/** Le voci con ora di un giorno, tagliate al giorno, in colonne quando si sovrappongono. */
export function layoutDay(occs: Occurrence[], day: string, minHeight = 25): Placed[] {
  const ev = occs
    .filter((o) => !o.allDay)
    .map((o) => {
      const top = dayOf(o.start) < day ? 0 : minuteOfDay(o.start);
      const end = dayOf(o.end) > day ? 1440 : dayOf(o.end) < day ? 0 : minuteOfDay(o.end);
      return { o, top, height: Math.max(minHeight, end - top), col: 0, cols: 1 };
    })
    .filter((p) => p.top < 1440)
    .sort((a, b) => a.top - b.top || b.height - a.height);
  const out: Placed[] = [];
  let group: Placed[] = [];
  let colEnds: number[] = [];
  let groupEnd = -1;
  const close = () => {
    for (const p of group) p.cols = colEnds.length;
    out.push(...group);
    group = [];
    colEnds = [];
  };
  for (const p of ev) {
    if (p.top >= groupEnd && group.length) close();
    let c = colEnds.findIndex((end) => end <= p.top);
    if (c < 0) c = colEnds.push(0) - 1;
    colEnds[c] = p.top + p.height;
    p.col = c;
    group.push(p);
    groupEnd = Math.max(groupEnd, p.top + p.height);
  }
  close();
  return out;
}
