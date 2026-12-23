import { expect, test } from "bun:test";
import { parsePatch } from "../src/lib/patch";

test("parsePatch: file nuovi, modificati, binari e conteggi", () => {
  const patch = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1..2 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,3 @@ function a()",
    " uno",
    "-due",
    "+DUE",
    " tre",
    "diff --git a/n.md b/n.md",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/n.md",
    "@@ -0,0 +1,2 @@",
    "+ciao",
    "+mondo",
    "diff --git a/img.png b/img.png",
    "new file mode 100644",
    "Binary files /dev/null and b/img.png differ",
  ].join("\n");
  const files = parsePatch(patch);
  expect(files.map((f) => [f.path, f.status, f.add, f.del, f.binary])).toEqual([
    ["src/a.ts", "modified", 1, 1, false],
    ["n.md", "added", 2, 0, false],
    ["img.png", "added", 0, 0, true],
  ]);
  expect(files[0].hunks[0]).toEqual({ oldStart: 1, newStart: 1, heading: "function a()", lines: [" uno", "-due", "+DUE", " tre"] });
  // le righe "--- a/" e "+++ b/" non contano come modifiche
  expect(files[1].hunks[0].lines).toEqual(["+ciao", "+mondo"]);
});
