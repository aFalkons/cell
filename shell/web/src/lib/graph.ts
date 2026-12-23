// Corsie del grafo dei commit (come Git Graph): ogni commit sta nella corsia che lo aspettava, i genitori proseguono
// sotto; i rami che si riuniscono convergono. Calcolo puro, testato in test/graph.test.ts.

export type GraphCommit = { sha: string; parents: string[] };
export type Seg = [number, number];
export type GraphRow = { col: number; top: Seg[]; bottom: Seg[] };

export function layout(commits: GraphCommit[]): { rows: GraphRow[]; width: number } {
  let lanes: (string | null)[] = [];
  let widest = 1;
  const rows = commits.map((c) => {
    let col = lanes.indexOf(c.sha);
    if (col === -1) {
      col = lanes.indexOf(null);
      if (col === -1) {
        col = lanes.length;
        lanes.push(null);
      }
    }
    const top: Seg[] = [];
    lanes.forEach((v, i) => v && top.push([i, v === c.sha ? col : i]));
    const next = lanes.map((v) => (v === c.sha ? null : v));
    const bottom: Seg[] = [];
    next.forEach((v, i) => v && bottom.push([i, i]));
    c.parents.forEach((p, n) => {
      let k = next.indexOf(p);
      if (n === 0 && k > col) {
        // il primo genitore era atteso più a destra: la sua corsia confluisce in quella del commit (il ramo
        // principale resta dritto a sinistra, come in Git Graph)
        next[k] = null;
        const i = bottom.findIndex(([a, b]) => a === k && b === k);
        if (i >= 0) bottom[i] = [k, col];
        k = -1;
      }
      if (k === -1) {
        k = n === 0 && next[col] == null ? col : next.indexOf(null);
        if (k === -1) {
          k = next.length;
          next.push(null);
        }
        next[k] = p;
      }
      bottom.push([col, k]);
    });
    while (next.length && next[next.length - 1] == null) next.pop();
    widest = Math.max(widest, lanes.length, next.length, col + 1);
    lanes = next;
    return { col, top, bottom };
  });
  return { rows, width: Math.min(widest, 10) };
}
