// Unified diff (git) → file con hunk, per la schermata delle modifiche.
import type { Hunk } from "../chat/useChat";

export type FilePatch = {
  path: string;
  status: "added" | "deleted" | "modified" | "renamed";
  add: number;
  del: number;
  binary: boolean;
  hunks: Hunk[];
};

export function parsePatch(patch: string): FilePatch[] {
  const files: FilePatch[] = [];
  let cur: FilePatch | null = null;
  let hunk: Hunk | null = null;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = line.match(/^diff --git a\/(.*) b\/(.*)$/);
      cur = { path: m?.[2] ?? line.slice(11), status: "modified", add: 0, del: 0, binary: false, hunks: [] };
      files.push(cur);
      hunk = null; // le righe "--- a/…" e "+++ b/…" stanno prima del primo @@
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("@@")) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/);
      hunk = { oldStart: Number(m?.[1] ?? 0), newStart: Number(m?.[2] ?? 0), heading: m?.[3] ?? "", lines: [] };
      cur.hunks.push(hunk);
    } else if (hunk && (line[0] === " " || line[0] === "+" || line[0] === "-")) {
      hunk.lines.push(line);
      if (line[0] === "+") cur.add++;
      else if (line[0] === "-") cur.del++;
    } else if (!hunk) {
      if (line.startsWith("new file mode")) cur.status = "added";
      else if (line.startsWith("deleted file mode")) cur.status = "deleted";
      else if (line.startsWith("rename to ")) cur.status = "renamed";
      else if (line.startsWith("Binary files")) cur.binary = true;
    }
  }
  return files;
}
