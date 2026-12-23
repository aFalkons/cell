/**
 * Git di un progetto, come gli strumenti Git di VS Code (Source Control + Git Graph): working tree con stage/commit,
 * grafo dei commit di tutti i rami, dettaglio di un commit con i diff, rami locali e remoti, tag, stash, fetch/pull/push.
 *
 * `git` gira direttamente nella cartella del progetto (argv, niente shell). Niente operazioni distruttive dal telefono:
 * nessun discard, nessuna cancellazione di rami, nessun force push; il pull è solo fast-forward. Le azioni sui file
 * accettano solo percorsi che compaiono nello stato del repository.
 */

import { BadRequest } from "./gx.ts";
import { inventory } from "./inventory.ts";

/**
 * Un progetto può portarsi dietro la sua configurazione di Git, e alcune voci sono comandi da eseguire. Qui si leggono
 * anche progetti appena scaricati (la Home li guarda tutti), quindi si spengono quelle che partono da sole: il
 * controllo dei file (core.fsmonitor), i repository nascosti in una sottocartella, i programmi per i diff.
 */
export const GIT = ["git", "-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit"];
const NO_EXT = ["--no-ext-diff", "--no-textconv"];

const ENV = {
  ...process.env,
  GIT_LITERAL_PATHSPECS: "1", // un file che si chiama "*" è quel file, non tutti
  GIT_TERMINAL_PROMPT: "0", // mai fermarsi ad aspettare una password
  GIT_OPTIONAL_LOCKS: "0", // le letture non prendono il lock dell'indice (gli agenti lavorano negli stessi repo)
  LC_ALL: "C",
};
const US = "\x1f";
const RS = "\x1e";
const MAX_PATCH = 400_000;

type Run = { code: number; out: string; err: string };

async function git(cwd: string, args: string[], timeoutMs = 30_000, input?: string): Promise<Run> {
  const p = Bun.spawn([...GIT, ...args], { cwd, env: ENV, stdin: input != null ? "pipe" : "ignore", stdout: "pipe", stderr: "pipe" });
  if (input != null && p.stdin) {
    p.stdin.write(input);
    p.stdin.end();
  }
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { code, out, err };
}

async function ok(cwd: string, args: string[], timeoutMs?: number, input?: string) {
  const r = await git(cwd, args, timeoutMs, input);
  if (r.code !== 0) throw new BadRequest((r.err || r.out).trim().split("\n").slice(-3).join(" ") || `git ${args[0]}: errore ${r.code}`);
  return r.out;
}

/** La cartella del repository del progetto, oppure null se non è un repo Git. */
async function repo(projectId: string): Promise<string | null> {
  const p = (await inventory()).projects.find((x) => x.id === projectId);
  if (!p?.path) throw new BadRequest("progetto sconosciuto");
  const r = await git(p.path, ["rev-parse", "--show-toplevel"], 10_000);
  return r.code === 0 ? r.out.trim() : null;
}
async function needRepo(projectId: string) {
  const root = await repo(projectId);
  if (!root) throw new BadRequest("questo progetto non è un repository Git");
  return root;
}

// ------------------------------------------------------------------ working tree

export type FileState = {
  path: string;
  /** per i rinominati: il nome di prima */
  from: string | null;
  /** lettera per l'indice (stage) e per il working tree: M A D R C U ? */
  index: string;
  work: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflict: boolean;
};

export async function status(projectId: string) {
  const root = await repo(projectId);
  if (!root) return { isRepo: false as const };
  const out = await ok(root, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]);
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let head = "";
  const files: FileState[] = [];
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) continue;
    if (line.startsWith("# branch.oid ")) head = line.slice(13);
    else if (line.startsWith("# branch.head ")) branch = line.slice(14) === "(detached)" ? null : line.slice(14);
    else if (line.startsWith("# branch.upstream ")) upstream = line.slice(18);
    else if (line.startsWith("# branch.ab ")) {
      const m = line.match(/\+(\d+) -(\d+)/);
      if (m) [ahead, behind] = [Number(m[1]), Number(m[2])];
    } else if (line[0] === "1" || line[0] === "2") {
      // 1 XY sub mH mI mW hH hI path   |   2 XY sub mH mI mW hH hI Xscore path\0origPath
      const f = line.split(" ");
      const xy = f[1];
      const path = f.slice(line[0] === "1" ? 8 : 9).join(" ");
      const from = line[0] === "2" ? parts[++i] : null;
      files.push({ path, from, index: xy[0], work: xy[1], staged: xy[0] !== ".", unstaged: xy[1] !== ".", untracked: false, conflict: false });
    } else if (line[0] === "u") {
      const f = line.split(" ");
      files.push({ path: f.slice(10).join(" "), from: null, index: "U", work: "U", staged: false, unstaged: true, untracked: false, conflict: true });
    } else if (line[0] === "?") {
      files.push({ path: line.slice(2), from: null, index: "?", work: "?", staged: false, unstaged: false, untracked: true, conflict: false });
    }
  }
  const stashes = (await git(root, ["stash", "list", "--format=%gd"])).out.split("\n").filter(Boolean).length;
  return { isRepo: true as const, root, branch, head: head.slice(0, 12), detached: branch == null, upstream, ahead, behind, files, stashes };
}

/** Il diff di un file del working tree (in stage o no); per i non tracciati, tutto il file come aggiunto. */
export async function fileDiff(projectId: string, path: string, staged: boolean) {
  const root = await needRepo(projectId);
  const st = await status(projectId);
  const f = st.isRepo ? st.files.find((x) => x.path === path) : null;
  if (!f) throw new BadRequest("il file non è tra le modifiche");
  const r = f.untracked
    ? await git(root, ["diff", ...NO_EXT, "--no-index", "--no-color", "--", "/dev/null", path]) // esce con 1 quando ci sono differenze
    : await git(root, ["diff", ...NO_EXT, "--no-color", "-M", ...(staged ? ["--cached"] : []), "--", path, ...(f.from ? [f.from] : [])]);
  if (r.code > 1) throw new BadRequest(r.err.trim() || "diff non riuscito");
  return { path, staged, patch: r.out.length > MAX_PATCH ? r.out.slice(0, MAX_PATCH) : r.out, truncated: r.out.length > MAX_PATCH };
}

// ------------------------------------------------------------------ storia

export type Commit = { sha: string; parents: string[]; author: string; date: number; refs: string[]; subject: string };

const parseCommits = (out: string): Commit[] =>
  out
    .split(RS)
    .map((r) => r.replace(/^\n/, ""))
    .filter(Boolean)
    .map((r) => {
      const [sha, parents, author, date, refs, subject] = r.split(US);
      return {
        sha,
        parents: parents ? parents.split(" ") : [],
        author,
        date: Number(date) * 1000,
        refs: refs
          ? refs
              .split(", ")
              .map((x) => x.trim())
              .filter((x) => x && x !== "refs/stash")
          : [],
        subject,
      };
    });

/** Commit di tutti i rami (o di uno), in ordine topologico per disegnare il grafo. */
export async function log(projectId: string, o: { skip: number; limit: number; ref?: string }) {
  const root = await needRepo(projectId);
  const limit = Math.min(Math.max(o.limit || 60, 1), 200);
  const skip = Math.max(o.skip || 0, 0);
  const which = o.ref ? [validRef(o.ref)] : ["--exclude=refs/stash", "--all"];
  const out = await ok(root, ["log", ...which, "--topo-order", `--format=%H${US}%P${US}%an${US}%at${US}%D${US}%s${RS}`, "-n", String(limit + 1), "--skip", String(skip)]);
  const commits = parseCommits(out);
  return { commits: commits.slice(0, limit), hasMore: commits.length > limit, skip };
}

/** Un commit: messaggio completo, file cambiati con le righe, e il diff (rispetto al primo genitore per i merge). */
export async function commit(projectId: string, sha: string) {
  const root = await needRepo(projectId);
  if (!/^[0-9a-f]{4,40}$/i.test(sha)) throw new BadRequest("commit non valido");
  const head = await ok(root, ["show", "-s", `--format=%H${US}%P${US}%an${US}%ae${US}%at${US}%D${US}%B`, sha]);
  const [full, parents, author, email, date, refs, ...body] = head.split(US);
  const numstat = await ok(root, ["show", ...NO_EXT, "--format=", "--numstat", "-M", "--diff-merges=first-parent", sha]);
  const files = numstat
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [a, d, ...p] = l.split("\t");
      return { path: p.join("\t"), add: a === "-" ? null : Number(a), del: d === "-" ? null : Number(d) };
    });
  const patch = await ok(root, ["show", ...NO_EXT, "--format=", "--patch", "--no-color", "-M", "--diff-merges=first-parent", sha], 60_000);
  return {
    sha: full.trim(),
    parents: parents ? parents.split(" ") : [],
    author,
    email,
    date: Number(date) * 1000,
    refs: refs ? refs.split(", ").filter(Boolean) : [],
    message: body.join(US).trim(),
    files,
    patch: patch.length > MAX_PATCH ? patch.slice(0, MAX_PATCH) : patch,
    truncated: patch.length > MAX_PATCH,
  };
}

// ------------------------------------------------------------------ rami, tag, stash, remoti

export async function refs(projectId: string) {
  const root = await needRepo(projectId);
  const fmt = `%(refname)${US}%(refname:short)${US}%(objectname:short)${US}%(upstream:short)${US}%(upstream:track,nobracket)${US}%(committerdate:unix)${US}%(subject)${US}%(HEAD)`;
  const rows = (await ok(root, ["for-each-ref", `--format=${fmt}`, "--sort=-committerdate", "refs/heads", "refs/remotes", "refs/tags"]))
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [full, name, sha, upstream, track, date, subject, isHead] = l.split(US);
      const ahead = Number(track.match(/ahead (\d+)/)?.[1] ?? 0);
      const behind = Number(track.match(/behind (\d+)/)?.[1] ?? 0);
      return { full, name, sha, upstream: upstream || null, ahead, behind, gone: track === "gone", date: Number(date) * 1000, subject, current: isHead === "*" };
    });
  const stashes = (await git(root, ["stash", "list", `--format=%gd${US}%ct${US}%s`])).out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [ref, date, subject] = l.split(US);
      return { ref, date: Number(date) * 1000, subject };
    });
  const remotes = [...new Set((await git(root, ["remote"])).out.split("\n").filter(Boolean))];
  return {
    local: rows.filter((r) => r.full.startsWith("refs/heads/")),
    remote: rows.filter((r) => r.full.startsWith("refs/remotes/") && !r.full.endsWith("/HEAD")),
    tags: rows.filter((r) => r.full.startsWith("refs/tags/")),
    stashes,
    remotes,
  };
}

// ------------------------------------------------------------------ azioni

function validRef(name: unknown): string {
  const s = String(name ?? "");
  if (!/^[\w][\w./-]{0,200}$/.test(s) || s.includes("..") || s.endsWith(".lock") || s.endsWith("/")) throw new BadRequest("nome di ramo non valido");
  return s;
}

/** Solo percorsi che git conosce in questo momento (niente percorsi arbitrari dal telefono). */
async function knownPaths(projectId: string, paths: unknown): Promise<string[]> {
  const list = Array.isArray(paths) ? paths.map(String) : [];
  if (!list.length) throw new BadRequest("nessun file");
  const st = await status(projectId);
  const known = new Set(st.isRepo ? st.files.flatMap((f) => [f.path, ...(f.from ? [f.from] : [])]) : []);
  for (const p of list) if (!known.has(p)) throw new BadRequest(`file non tra le modifiche: ${p}`);
  return list;
}

export async function action(projectId: string, b: Record<string, unknown>) {
  const root = await needRepo(projectId);
  switch (b.action) {
    case "stage":
      await ok(root, ["add", "--", ...(await knownPaths(projectId, b.paths))]);
      break;
    case "unstage":
      await ok(root, ["restore", "--staged", "--", ...(await knownPaths(projectId, b.paths))]);
      break;
    case "stageAll":
      await ok(root, ["add", "-A"]);
      break;
    case "unstageAll":
      await ok(root, ["restore", "--staged", "--", "."]);
      break;
    case "commit": {
      const message = String(b.message ?? "").trim();
      if (!message) throw new BadRequest("scrivi il messaggio del commit");
      if (message.length > 10_000) throw new BadRequest("messaggio troppo lungo");
      const st = await status(projectId);
      if (!st.isRepo || !st.files.some((f) => f.staged)) throw new BadRequest("niente in stage da committare");
      await ok(root, ["commit", "-F", "-"], 60_000, message); // il messaggio dallo stdin: nessun problema con "-" o virgolette
      break;
    }
    case "fetch":
      await ok(root, ["fetch", "--all", "--prune"], 120_000);
      break;
    case "pull":
      await ok(root, ["pull", "--ff-only"], 120_000);
      break;
    case "push": {
      const st = await status(projectId);
      if (!st.isRepo || !st.branch) throw new BadRequest("non sei su un ramo");
      // primo push di un ramo nuovo: imposta il remoto (origin, se c'è)
      if (!st.upstream) await ok(root, ["push", "--set-upstream", "origin", st.branch], 120_000);
      else await ok(root, ["push"], 120_000);
      break;
    }
    case "switch": {
      const name = validRef(b.branch);
      // un ramo remoto (origin/x) diventa un ramo locale che lo segue
      const remote = (await git(root, ["show-ref", "--verify", "--quiet", `refs/remotes/${name}`])).code === 0;
      if (remote) await ok(root, ["switch", "--track", name]);
      else await ok(root, ["switch", name]);
      break;
    }
    case "createBranch": {
      const name = validRef(b.name);
      await ok(root, ["check-ref-format", "--branch", name]);
      await ok(root, ["switch", "-c", name]);
      break;
    }
    case "stash": {
      const msg = String(b.message ?? "").trim().slice(0, 200);
      await ok(root, ["stash", "push", "--include-untracked", ...(msg ? ["-m", msg] : [])]);
      break;
    }
    case "stashApply":
    case "stashPop": {
      const ref = String(b.ref ?? "");
      if (!/^stash@\{\d+\}$/.test(ref)) throw new BadRequest("stash non valido");
      await ok(root, ["stash", b.action === "stashPop" ? "pop" : "apply", ref]);
      break;
    }
    default:
      throw new BadRequest("azione non valida");
  }
  return { ok: true };
}
