import { expect, test } from "bun:test";
import { layout } from "../src/lib/graph";

test("grafo: ramo che si separa e si riunisce (merge)", () => {
  // M = merge di B (main) e C (feature); B e C partono entrambi da D
  const { rows, width } = layout([
    { sha: "M", parents: ["B", "C"] },
    { sha: "C", parents: ["D"] },
    { sha: "B", parents: ["D"] },
    { sha: "D", parents: [] },
  ]);
  expect(width).toBe(2);
  expect(rows.map((r) => r.col)).toEqual([0, 1, 0, 0]);
  // dal merge partono due linee: una scende dritta, l'altra va nella corsia 1
  expect(rows[0].bottom).toEqual([[0, 0], [0, 1]]);
  // C sta nella corsia 1 mentre la 0 passa accanto
  expect(rows[1].top).toEqual([[0, 0], [1, 1]]);
  // sotto B la corsia di C confluisce nella 0: D resta sul ramo principale, a sinistra
  expect(rows[2].bottom).toEqual([[1, 0], [0, 0]]);
  expect(rows[3].top).toEqual([[0, 0]]);
  expect(rows[3].bottom).toEqual([]);
});

test("grafo: storia lineare in una corsia sola", () => {
  const { rows, width } = layout([
    { sha: "C", parents: ["B"] },
    { sha: "B", parents: ["A"] },
    { sha: "A", parents: [] },
  ]);
  expect(width).toBe(1);
  expect(rows.every((r) => r.col === 0)).toBe(true);
});
