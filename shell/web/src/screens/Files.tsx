// File del progetto (sola lettura): una cartella alla volta, ricerca, anteprima.
// Cartella e file aperto stanno nell'indirizzo (#/p/<id>/files?dir=…&file=…): Indietro torna al passo prima.
import { useEffect, useMemo, useState } from "react";
import type { View } from "../App";
import { CodeView } from "../chat/CodeView";
import { Markdown } from "../chat/Markdown";
import { copyText } from "../chat/copy";
import { sendToComposer } from "../chat/draft";
import { hub, useInventory, type DocsEntry, type FileView } from "../hub";
import { Icon, type IconName } from "../icons";
import { pins, usePins } from "../pins";
import { ActionSheet, IconButton, ScreenHeader, Skeleton, useLongPress, useToast, type Action } from "../ui";

const size = (n: number | null) => (n == null ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

const CODE = /\.(tsx?|jsx?|mjs|cjs|json|css|scss|html?|py|rb|go|rs|java|kt|swift|sh|zsh|bash|ya?ml|toml|c|h|cpp|m|mm|sql|lua|php|vue|svelte|xml|gradle)$/i;
export function fileIcon(name: string, dir = false): IconName {
  if (dir) return "folder";
  if (/\.(md|mdx|txt|rst)$/i.test(name)) return "fileText";
  if (/\.(png|jpe?g|gif|webp|svg|ico|heic|avif|bmp)$/i.test(name)) return "image";
  if (CODE.test(name)) return "fileCode";
  return "file";
}

/** "Menziona in una sessione": le sessioni agente del progetto; il percorso va nel composer, non si invia. */
function MentionSheet({ projectId, path, go, close }: { projectId: string; path: string; go: (v: View) => void; close: () => void }) {
  const { inv } = useInventory();
  const sessions = (inv?.sessions ?? []).filter((s) => s.projectId === projectId && s.kind !== "terminal" && s.agent);
  return (
    <ActionSheet
      title="Menziona in una sessione"
      subtitle={`@${path} va nel composer: lo mandi tu.`}
      onClose={close}
      actions={
        sessions.length
          ? sessions.map((s) => ({
              label: s.title || "Sessione senza titolo",
              hint: s.agent,
              icon: "open" as const,
              onPick: () => {
                sendToComposer(s.id, `@${path} `);
                go({ name: "session", id: s.id });
              },
            }))
          : [{ label: "Nessuna sessione agente in questo progetto", disabled: true, onPick: () => {} }]
      }
    />
  );
}

function Viewer({ projectId, path, go, back }: { projectId: string; path: string; go: (v: View) => void; back: () => void }) {
  const toast = useToast();
  const [file, setFile] = useState<FileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<"menu" | "mention" | null>(null);
  useEffect(() => {
    setFile(null);
    setError(null);
    hub.file(projectId, path).then(setFile, (e) => setError((e as Error).message));
  }, [projectId, path]);
  const raw = hub.rawUrl(projectId, path);
  const name = path.split("/").pop() ?? path;
  const dir = path.split("/").slice(0, -1).join("/");
  const copy = () => copyText(path) && toast("Percorso copiato");
  // fissato: lo ritrovi in home sotto il progetto, accanto alle sessioni (pins.ts)
  usePins();
  const pinned = pins.has(projectId, path);
  const togglePin = () => toast(pins.toggle(projectId, path) ? "Fissato in home, sotto il progetto" : "Tolto dalla home");
  return (
    <>
      <ScreenHeader
        back={back}
        title={name}
        meta={[dir || "/", file && size(file.size)].filter(Boolean).join(" · ")}
        actions={
          <>
            <IconButton icon="pin" label={pinned ? "Togli dalla home" : "Fissa in home"} accent={pinned} onClick={togglePin} />
            <IconButton icon="copy" label="Copia percorso" onClick={copy} />
            <IconButton icon="more" label="Altre azioni" onClick={() => setMenu("menu")} />
          </>
        }
      />
      {error && <div className="banner">{error}</div>}
      <main className="scroll viewer">
        {!file && !error && <Skeleton rows={10} kind="line" />}
        {file?.kind === "markdown" && <Markdown text={file.text ?? ""} onCopied={() => toast("Copiato")} />}
        {(file?.kind === "text" || file?.kind === "html") && <CodeView path={file.path} text={file.text ?? ""} />}
        {file?.kind === "image" && <img className="preview-img" src={raw} alt={file.name} />}
        {file?.kind === "video" && <video className="preview-img" src={raw} controls playsInline />}
        {file?.kind === "audio" && <audio src={raw} controls />}
        {(file?.kind === "binary" || file?.kind === "large") && (
          <p className="empty">{file.kind === "large" ? "File troppo grande per l'anteprima" : "File non di testo"} · {size(file.size)}</p>
        )}
      </main>
      {menu === "menu" && (
        <ActionSheet
          title={name}
          subtitle={path}
          onClose={() => setMenu(null)}
          actions={[
            { label: pinned ? "Togli dalla home" : "Fissa in home", icon: "pin", hint: pinned ? undefined : "lo trovi in home sotto il progetto", onPick: togglePin },
            { label: "Menziona in una sessione…", icon: "open", hint: "mette @percorso nel composer", keepOpen: true, onPick: () => setMenu("mention") },
            { label: "Copia percorso", icon: "copy", onPick: copy },
            { label: "Apri l'originale", icon: "external", hint: "il file così com'è, nel browser", onPick: () => window.open(raw, "_blank", "noopener") },
          ]}
        />
      )}
      {menu === "mention" && <MentionSheet projectId={projectId} path={path} go={go} close={() => setMenu(null)} />}
    </>
  );
}

/** Una riga della lista. Su un file la pressione lunga apre il menu (fissa in home, copia il percorso). */
function FileRow({ e, label, pinned, onOpen, onMenu }: { e: DocsEntry; label: string; pinned: boolean; onOpen: () => void; onMenu: () => void }) {
  const press = useLongPress(onMenu, onOpen);
  const dir = e.kind === "directory";
  return (
    <button className={`file-row${dir ? " dir" : ""}`} {...(dir ? { onClick: onOpen } : press)}>
      <Icon name={fileIcon(e.name, dir)} size={18} className="file-icon" />
      <span className="file-name">{label}</span>
      {pinned && <Icon name="pin" size={13} className="file-pin" />}
      <span className="file-size">{dir ? <Icon name="right" size={16} /> : size(e.size)}</span>
    </button>
  );
}

export function Files({ projectId, dir, file, go, back }: { projectId: string; dir: string; file: string | null; go: (v: View) => void; back: () => void }) {
  const { inv } = useInventory();
  const toast = useToast();
  usePins();
  const [fileMenu, setFileMenu] = useState<DocsEntry | null>(null);
  const project = inv?.projects.find((p) => p.id === projectId);
  const [entries, setEntries] = useState<DocsEntry[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (file) return;
    setEntries(null);
    setError(null);
    const q = query.trim();
    const t = setTimeout(
      () => (q ? hub.searchFiles(projectId, q) : hub.files(projectId, dir)).then((r) => setEntries(r.entries), (e) => setError((e as Error).message)),
      q ? 250 : 0,
    );
    return () => clearTimeout(t);
  }, [projectId, dir, query, file]);

  // Prima le cartelle, poi i file (la ricerca resta nell'ordine di pertinenza)
  const sorted = useMemo(
    () => (entries && !query.trim() ? [...entries].sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory")) : entries),
    [entries, query],
  );

  if (file) return <Viewer projectId={projectId} path={file} go={go} back={back} />;
  const crumbs = dir ? dir.split("/") : [];
  const name = project?.name ?? "progetto";
  const openDir = (d: string) => go({ name: "files", projectId, dir: d || undefined });
  return (
    <>
      <ScreenHeader back={back} title={crumbs.length ? crumbs[crumbs.length - 1] : name} meta={crumbs.length ? name : "File del progetto"} />
      {crumbs.length > 0 && (
        <nav className="crumbs">
          <button onClick={() => openDir("")}>
            <Icon name="folder" size={14} /> {name}
          </button>
          {crumbs.map((c, i) => (
            <button key={i} className={i === crumbs.length - 1 ? "on" : ""} onClick={() => openDir(crumbs.slice(0, i + 1).join("/"))}>
              {c}
            </button>
          ))}
        </nav>
      )}
      <input className="search" placeholder="Cerca nel progetto" value={query} onChange={(e) => setQuery(e.target.value)} />
      {error && <div className="banner">{error}</div>}
      <main className="scroll files">
        {!sorted && !error && <Skeleton rows={7} kind="file" />}
        {sorted?.length === 0 && <p className="empty">{query ? "Nessun file trovato" : "Cartella vuota"}</p>}
        {sorted?.map((e) => (
          <FileRow
            key={e.path}
            e={e}
            label={query ? e.path : e.name}
            pinned={e.kind === "file" && pins.has(projectId, e.path)}
            onOpen={() => {
              if (e.kind === "directory") {
                setQuery("");
                openDir(e.path);
              } else go({ name: "files", projectId, dir: dir || undefined, file: e.path });
            }}
            onMenu={() => setFileMenu(e)}
          />
        ))}
      </main>
      {fileMenu && (
        <ActionSheet
          title={fileMenu.name}
          subtitle={fileMenu.path}
          onClose={() => setFileMenu(null)}
          actions={
            [
              { label: "Apri", icon: "open", onPick: () => go({ name: "files", projectId, dir: dir || undefined, file: fileMenu.path }) },
              pins.has(projectId, fileMenu.path)
                ? { label: "Togli dalla home", icon: "pin", onPick: () => (pins.remove(projectId, fileMenu.path), toast("Tolto dalla home")) }
                : { label: "Fissa in home", icon: "pin", hint: "lo trovi in home sotto il progetto", onPick: () => (pins.toggle(projectId, fileMenu.path), toast("Fissato in home, sotto il progetto")) },
              { label: "Copia percorso", icon: "copy", onPick: () => copyText(fileMenu.path) && toast("Percorso copiato") },
            ] satisfies Action[]
          }
        />
      )}
    </>
  );
}
