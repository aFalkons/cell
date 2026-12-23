// Git del progetto, sul modello degli strumenti Git di VS Code (Source Control + Git Graph):
// Modifiche (stage, commit), Storia (grafo di tutti i rami, dettaglio dei commit con i diff), Rami (locali, remoti,
// tag, stash), più fetch / pull / push. Niente operazioni distruttive dal telefono (vedi hub/git.ts).
import { useEffect, useMemo, useState } from "react";
import type { View } from "../App";
import { Diff } from "../chat/Transcript";
import { copyText } from "../chat/copy";
import { ago, hub, useInventory, type GitCommit, type GitCommitDetail, type GitFile, type GitRefs, type GitStatus } from "../hub";
import { layout, type GraphRow } from "../lib/graph";
import { parsePatch } from "../lib/patch";
import { ActionSheet, ConfirmSheet, IconButton, PromptSheet, ScreenHeader, Sheet, useRunner, useToast } from "../ui";
import "./Git.css";

type Tab = "changes" | "history" | "branches";
type Repo = Extract<GitStatus, { isRepo: true }>;
const when = (ms: number) => ago(new Date(ms).toISOString());
const short = (sha: string) => sha.slice(0, 7);
const LETTER: Record<string, string> = { M: "M", A: "A", D: "D", R: "R", C: "C", U: "!", "?": "U", T: "T" };

// ------------------------------------------------------------------ grafo dei commit

const LANE = 13;
const ROW = 52;
const MID = ROW / 2;
const COLORS = ["var(--accent)", "#f472b6", "#a78bfa", "#34d399", "#fbbf24", "#60a5fa", "#fb7185", "#2dd4bf"];

function GraphCell({ row, width }: { row: GraphRow; width: number }) {
  const x = (i: number) => 8 + Math.min(i, 9) * LANE;
  const color = (i: number) => COLORS[i % COLORS.length];
  const curve = (x1: number, y1: number, x2: number, y2: number) =>
    x1 === x2 ? `M${x1} ${y1}L${x2} ${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
  return (
    <svg className="git-graph" width={8 + width * LANE} height={ROW} aria-hidden>
      {row.top.map(([a, b], i) => (
        <path key={`t${i}`} d={curve(x(a), 0, x(b), MID)} stroke={color(a)} />
      ))}
      {row.bottom.map(([a, b], i) => (
        <path key={`b${i}`} d={curve(x(a), MID, x(b), ROW)} stroke={color(b)} />
      ))}
      <circle cx={x(row.col)} cy={MID} r={4.5} fill={color(row.col)} />
    </svg>
  );
}

function RefBadges({ refs }: { refs: string[] }) {
  return (
    <>
      {refs.map((r) => {
        const head = r.startsWith("HEAD -> ");
        const name = head ? r.slice(8) : r;
        const kind = r.startsWith("tag: ") ? "tag" : head ? "head" : name.includes("/") ? "remote" : r === "HEAD" ? "head" : "branch";
        return (
          <span key={r} className={`git-ref ${kind}`}>
            {kind === "tag" ? `🏷 ${name.slice(5)}` : name}
          </span>
        );
      })}
    </>
  );
}

// ------------------------------------------------------------------ fogli

function FileDiffSheet({ projectId, file, staged, go, close }: { projectId: string; file: GitFile; staged: boolean; go: (v: View) => void; close: () => void }) {
  const [data, setData] = useState<{ patch: string; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    hub.gitDiff(projectId, file.path, staged).then(setData, (e) => setError((e as Error).message));
  }, [projectId, file.path, staged]);
  const hunks = useMemo(() => (data ? parsePatch(data.patch).flatMap((f) => f.hunks) : []), [data]);
  const dir = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
  return (
    <Sheet title={file.path.split("/").pop()} onClose={close}>
      <div className="sheet-detail">
        {file.path} · {staged ? "in stage" : file.untracked ? "non tracciato" : "non in stage"}
      </div>
      {error && <div className="banner">{error}</div>}
      {!data && !error && <p className="empty">Carico…</p>}
      {data && !hunks.length && <p className="empty">Nessuna differenza di testo (file binario o solo permessi).</p>}
      {hunks.length > 0 && <Diff hunks={hunks} />}
      {data?.truncated && <p className="empty">Diff troppo lungo: ne vedi solo una parte.</p>}
      {!file.work.includes("D") && file.index !== "D" && (
        <div className="sheet-row">
          <button className="btn" onClick={() => (close(), go({ name: "files", projectId, dir: dir || undefined, file: file.path }))}>
            Apri il file
          </button>
        </div>
      )}
    </Sheet>
  );
}

function CommitSheet({ projectId, sha, close }: { projectId: string; sha: string; close: () => void }) {
  const toast = useToast();
  const [c, setC] = useState<GitCommitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    hub.gitCommit(projectId, sha).then(setC, (e) => setError((e as Error).message));
  }, [projectId, sha]);
  const files = useMemo(() => (c ? parsePatch(c.patch) : []), [c]);
  const [subject, ...rest] = (c?.message ?? "").split("\n");
  return (
    <Sheet title={subject || short(sha)} onClose={close}>
      {error && <div className="banner">{error}</div>}
      {!c && !error && <p className="empty">Carico…</p>}
      {c && (
        <>
          <div className="sheet-detail">
            {c.author} · {new Date(c.date).toLocaleString("it-IT", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} ·{" "}
            <button className="link" onClick={() => copyText(c.sha) && toast("SHA copiato")}>
              {short(c.sha)}
            </button>
            {c.parents.length > 1 && " · merge"}
          </div>
          {c.refs.length > 0 && (
            <div className="git-refs-line">
              <RefBadges refs={c.refs} />
            </div>
          )}
          {rest.join("\n").trim() && <div className="prompt-full">{rest.join("\n").trim()}</div>}
          <div className="sheet-label">
            {c.files.length} file · <b className="add">+{c.files.reduce((s, f) => s + (f.add ?? 0), 0)}</b>{" "}
            <b className="del">−{c.files.reduce((s, f) => s + (f.del ?? 0), 0)}</b>
          </div>
          <div className="git-files">
            {c.files.map((f) => {
              const fp = files.find((x) => x.path === f.path);
              return (
                <div key={f.path}>
                  <button className="git-file" onClick={() => setOpen(open === f.path ? null : f.path)}>
                    <span className="git-file-name">
                      <span className="git-file-base">{f.path.split("/").pop()}</span>
                      <span className="git-file-dir">{f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""}</span>
                    </span>
                    <span className="tool-stats">
                      {f.add == null ? "bin" : (
                        <>
                          <b className="add">+{f.add}</b> <b className="del">−{f.del}</b>
                        </>
                      )}
                    </span>
                  </button>
                  {open === f.path && (fp?.hunks.length ? <Diff hunks={fp.hunks} /> : <p className="empty">Nessun diff di testo.</p>)}
                </div>
              );
            })}
          </div>
          {c.truncated && <p className="empty">Diff troppo lungo: alcuni file non hanno l'anteprima.</p>}
        </>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------------ schede

function Changes({ projectId, st, act, go }: { projectId: string; st: Repo; act: (b: Record<string, unknown>, ok: string) => Promise<boolean>; go: (v: View) => void }) {
  const [message, setMessage] = useState("");
  const [diff, setDiff] = useState<{ file: GitFile; staged: boolean } | null>(null);
  const staged = st.files.filter((f) => f.staged);
  const unstaged = st.files.filter((f) => f.unstaged && !f.conflict);
  const untracked = st.files.filter((f) => f.untracked);
  const conflicts = st.files.filter((f) => f.conflict);
  const commit = async () => {
    if (await act({ action: "commit", message }, "Commit fatto")) setMessage("");
  };
  const row = (f: GitFile, inStage: boolean) => {
    const letter = LETTER[inStage ? f.index : f.untracked ? "?" : f.work] ?? (inStage ? f.index : f.work);
    return (
      <div key={`${inStage}:${f.path}`} className="git-file">
        <button className="git-file-name" onClick={() => setDiff({ file: f, staged: inStage })}>
          <span className="git-file-base">{f.path.split("/").pop()}</span>
          <span className="git-file-dir">{f.from ? `← ${f.from}` : f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""}</span>
        </button>
        <span className={`git-letter l-${letter}`}>{letter}</span>
        {!f.conflict && (
          <button
            className="git-stage"
            aria-label={inStage ? "Togli dallo stage" : "Metti in stage"}
            onClick={() => act({ action: inStage ? "unstage" : "stage", paths: inStage && f.from ? [f.path, f.from] : [f.path] }, inStage ? "Tolto dallo stage" : "In stage")}
          >
            {inStage ? "−" : "+"}
          </button>
        )}
      </div>
    );
  };
  return (
    <>
      <div className="git-commit">
        <textarea className="field" rows={2} placeholder={staged.length ? `Messaggio del commit (${st.branch ?? "HEAD"})` : "Metti in stage qualcosa per fare il commit"} value={message} onChange={(e) => setMessage(e.target.value)} />
        <button className="btn primary" disabled={!staged.length || !message.trim()} onClick={commit}>
          Commit{staged.length ? ` (${staged.length})` : ""}
        </button>
      </div>
      {!st.files.length && <p className="empty">Nessuna modifica: il working tree è pulito.</p>}
      {conflicts.length > 0 && (
        <section>
          <div className="git-section">Conflitti · {conflicts.length}</div>
          {conflicts.map((f) => row(f, false))}
        </section>
      )}
      {staged.length > 0 && (
        <section>
          <div className="git-section">
            In stage · {staged.length}
            <button onClick={() => act({ action: "unstageAll" }, "Tutto fuori dallo stage")}>Togli tutti</button>
          </div>
          {staged.map((f) => row(f, true))}
        </section>
      )}
      {unstaged.length > 0 && (
        <section>
          <div className="git-section">
            Modifiche · {unstaged.length}
            <button onClick={() => act({ action: "stage", paths: unstaged.map((f) => f.path) }, "In stage")}>Aggiungi tutte</button>
          </div>
          {unstaged.map((f) => row(f, false))}
        </section>
      )}
      {untracked.length > 0 && (
        <section>
          <div className="git-section">
            Non tracciati · {untracked.length}
            <button onClick={() => act({ action: "stage", paths: untracked.map((f) => f.path) }, "In stage")}>Aggiungi tutti</button>
          </div>
          {untracked.map((f) => row(f, false))}
        </section>
      )}
      {diff && <FileDiffSheet projectId={projectId} file={diff.file} staged={diff.staged} go={go} close={() => setDiff(null)} />}
    </>
  );
}

function History({ projectId, version }: { projectId: string; version: number }) {
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = async (skip: number) => {
    setLoading(true);
    try {
      const r = await hub.gitLog(projectId, skip, 80);
      setCommits((prev) => (skip ? [...prev, ...r.commits] : r.commits));
      setHasMore(r.hasMore);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  };
  useEffect(() => {
    load(0);
  }, [projectId, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const graph = useMemo(() => layout(commits), [commits]);
  return (
    <>
      {error && <div className="banner">{error}</div>}
      {!commits.length && loading && <p className="empty">Carico la storia…</p>}
      <div className="git-history">
        {commits.map((c, i) => (
          <button key={c.sha} className="git-commit-row" onClick={() => setOpen(c.sha)}>
            <GraphCell row={graph.rows[i]} width={graph.width} />
            <span className="git-commit-body">
              <span className="git-commit-subject">
                <RefBadges refs={c.refs} />
                {c.subject}
              </span>
              <span className="git-commit-meta">
                {c.author} · {when(c.date)} · {short(c.sha)}
              </span>
            </span>
          </button>
        ))}
      </div>
      {hasMore && (
        <button className="btn more" disabled={loading} onClick={() => load(commits.length)}>
          {loading ? "Carico…" : "Commit più vecchi"}
        </button>
      )}
      {open && <CommitSheet projectId={projectId} sha={open} close={() => setOpen(null)} />}
    </>
  );
}

function Branches({ projectId, st, version, act }: { projectId: string; st: Repo; version: number; act: (b: Record<string, unknown>, ok: string) => Promise<boolean> }) {
  const [refs, setRefs] = useState<GitRefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ name: string; remote: boolean } | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; detail: string; label: string; body: Record<string, unknown>; ok: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [showRemote, setShowRemote] = useState(false);
  useEffect(() => {
    hub.gitRefs(projectId).then(setRefs, (e) => setError((e as Error).message));
  }, [projectId, version]);
  const dirty = st.files.length > 0;
  const switchTo = (name: string, remote: boolean) =>
    setConfirm({
      title: remote ? `Ramo locale da ${name}?` : `Passare a ${name}?`,
      detail: `${dirty ? "Hai modifiche non committate: git le porta sul nuovo ramo, o si ferma se vanno in conflitto. " : ""}Le sessioni al lavoro in questo progetto si troveranno sul nuovo ramo.`,
      label: "Passa",
      body: { action: "switch", branch: name },
      ok: `Ora sei su ${remote ? name.split("/").slice(1).join("/") : name}`,
    });
  return (
    <>
      {error && <div className="banner">{error}</div>}
      {!refs && !error && <p className="empty">Carico i rami…</p>}
      {refs && (
        <>
          <div className="git-section">
            Rami locali · {refs.local.length}
            <button onClick={() => setCreating(true)}>+ Nuovo ramo</button>
          </div>
          {refs.local.map((b) => (
            <button key={b.full} className={`git-branch${b.current ? " current" : ""}`} onClick={() => setMenu({ name: b.name, remote: false })}>
              <span className="git-branch-name">
                {b.current && <span className="git-dot" />}
                {b.name}
                {b.upstream && (
                  <span className="git-track">
                    {b.gone ? " remoto sparito" : `${b.ahead ? ` ↑${b.ahead}` : ""}${b.behind ? ` ↓${b.behind}` : ""}`}
                  </span>
                )}
              </span>
              <span className="git-branch-sub">
                {b.subject} · {when(b.date)}
              </span>
            </button>
          ))}
          {refs.remote.length > 0 && (
            <>
              <button className="git-section toggle" onClick={() => setShowRemote(!showRemote)}>
                Rami remoti · {refs.remote.length} {showRemote ? "▾" : "▸"}
              </button>
              {showRemote &&
                refs.remote.map((b) => (
                  <button key={b.full} className="git-branch" onClick={() => setMenu({ name: b.name, remote: true })}>
                    <span className="git-branch-name">{b.name}</span>
                    <span className="git-branch-sub">
                      {b.subject} · {when(b.date)}
                    </span>
                  </button>
                ))}
            </>
          )}
          <div className="git-section">
            Stash · {refs.stashes.length}
            {dirty && <button onClick={() => setConfirm({ title: "Mettere le modifiche in uno stash?", detail: "Tutte le modifiche, anche i file non tracciati, vengono messe da parte e il working tree torna pulito.", label: "Metti da parte", body: { action: "stash" }, ok: "Modifiche messe da parte" })}>+ Stash</button>}
          </div>
          {!refs.stashes.length && <p className="empty small">Nessuno stash.</p>}
          {refs.stashes.map((s) => (
            <div key={s.ref} className="git-branch static">
              <span className="git-branch-name">{s.subject}</span>
              <span className="git-branch-sub">
                {s.ref} · {when(s.date)}
              </span>
              <span className="git-stash-actions">
                <button onClick={() => act({ action: "stashApply", ref: s.ref }, "Stash applicato")}>Applica</button>
                <button onClick={() => setConfirm({ title: "Applicare e togliere lo stash?", detail: `${s.subject}: le modifiche tornano nel working tree e lo stash sparisce.`, label: "Applica e togli", body: { action: "stashPop", ref: s.ref }, ok: "Stash applicato e tolto" })}>
                  Applica e togli
                </button>
              </span>
            </div>
          ))}
          {refs.tags.length > 0 && (
            <>
              <div className="git-section">Tag · {refs.tags.length}</div>
              {refs.tags.slice(0, 30).map((t) => (
                <div key={t.full} className="git-branch static">
                  <span className="git-branch-name">🏷 {t.name}</span>
                  <span className="git-branch-sub">
                    {t.sha} · {when(t.date)}
                  </span>
                </div>
              ))}
            </>
          )}
        </>
      )}
      {menu && (
        <ActionSheet
          title={menu.name}
          onClose={() => setMenu(null)}
          actions={[
            { label: menu.remote ? "Crea il ramo locale e passa" : "Passa a questo ramo", onPick: () => switchTo(menu.name, menu.remote), hidden: !menu.remote && menu.name === st.branch },
            { label: "Copia il nome", onPick: () => copyText(menu.name) },
          ]}
        />
      )}
      {creating && <PromptSheet title="Nuovo ramo dal ramo attuale" confirm="Crea e passa" onClose={() => setCreating(false)} onSubmit={(name) => act({ action: "createBranch", name: name.trim() }, `Ora sei su ${name.trim()}`)} />}
      {confirm && <ConfirmSheet title={confirm.title} detail={confirm.detail} confirm={confirm.label} onClose={() => setConfirm(null)} onConfirm={() => act(confirm.body, confirm.ok)} />}
    </>
  );
}

// ------------------------------------------------------------------ schermata

export function Git({ projectId, go, back }: { projectId: string; go: (v: View) => void; back: () => void }) {
  const { inv } = useInventory();
  const project = inv?.projects.find((p) => p.id === projectId);
  const run = useRunner();
  const [tab, setTab] = useState<Tab>("changes");
  const [st, setSt] = useState<GitStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [sync, setSync] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => hub.gitStatus(projectId).then(setSt, (e) => setError((e as Error).message));
  useEffect(() => {
    load();
    const t = setInterval(load, 10_000); // gli agenti cambiano i file: lo stato si rilegge da solo
    return () => clearInterval(t);
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (body: Record<string, unknown>, ok: string) => {
    setBusy(String(body.action));
    const done = await run(() => hub.gitAction(projectId, body), ok);
    setBusy(null);
    await load();
    setVersion((v) => v + 1);
    return done;
  };

  const repo = st && st.isRepo ? st : null;
  const meta = repo
    ? `${repo.detached ? `HEAD ${repo.head.slice(0, 7)}` : repo.branch}${repo.upstream ? `${repo.ahead ? ` ↑${repo.ahead}` : ""}${repo.behind ? ` ↓${repo.behind}` : ""}${!repo.ahead && !repo.behind ? " · aggiornato" : ""}` : " · senza remoto"}${busy ? ` · ${busy}…` : ""}`
    : st
      ? "non è un repository"
      : "carico…";
  return (
    <>
      <ScreenHeader
        title={`Git · ${project?.name ?? projectId}`}
        meta={meta}
        back={back}
        actions={
          repo && (
            <>
              <IconButton icon="refresh" label="Rileggi" onClick={() => (load(), setVersion((v) => v + 1))} />
              <IconButton icon="branch" label="Sincronizza" onClick={() => setSync(true)} />
            </>
          )
        }
      />
      {error && <div className="banner">{error}</div>}
      {st && !st.isRepo && <p className="empty">Questo progetto non è un repository Git.</p>}
      {repo && (
        <>
          <div className="chips">
            {(
              [
                ["changes", `Modifiche${repo.files.length ? ` · ${repo.files.length}` : ""}`],
                ["history", "Storia"],
                ["branches", `Rami${repo.stashes ? ` · ${repo.stashes} stash` : ""}`],
              ] as [Tab, string][]
            ).map(([k, label]) => (
              <button key={k} className={`chip${tab === k ? " on" : ""}`} onClick={() => setTab(k)}>
                {label}
              </button>
            ))}
          </div>
          <main className="scroll git">
            {tab === "changes" && <Changes projectId={projectId} st={repo} act={act} go={go} />}
            {tab === "history" && <History projectId={projectId} version={version} />}
            {tab === "branches" && <Branches projectId={projectId} st={repo} version={version} act={act} />}
          </main>
        </>
      )}
      {sync && repo && (
        <ActionSheet
          title="Sincronizza"
          subtitle={repo.upstream ? `${repo.branch} ↔ ${repo.upstream}` : "Questo ramo non ha ancora un remoto"}
          onClose={() => setSync(false)}
          actions={[
            { label: "Fetch (scarica le novità di tutti i remoti)", onPick: () => act({ action: "fetch" }, "Fetch fatto") },
            { label: `Pull${repo.behind ? ` (${repo.behind} da scaricare)` : ""} · solo fast-forward`, onPick: () => act({ action: "pull" }, "Pull fatto"), hidden: !repo.upstream },
            { label: repo.upstream ? `Push${repo.ahead ? ` (${repo.ahead} da mandare)` : ""}` : "Push e imposta il remoto (origin)", onPick: () => act({ action: "push" }, "Push fatto"), hidden: repo.detached },
          ]}
        />
      )}
    </>
  );
}
