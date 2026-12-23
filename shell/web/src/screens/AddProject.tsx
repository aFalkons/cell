// Aggiungi progetto: una cartella del Mac diventa un progetto Ghostex (`ghostex add-project`).
// Mentre scrivi il percorso compaiono le cartelle che cominciano così, come il Tab del terminale.
import { useEffect, useState } from "react";
import { hub, type DirEntry } from "../hub";
import { Sheet, useRunner } from "../ui";

/** onAdded: al posto di chiudersi, dice quale progetto è nato (null se l'hub non lo sa). */
export function AddProjectSheet({ close, onAdded }: { close: () => void; onAdded?: (projectId: string | null) => void }) {
  const run = useRunner();
  const [path, setPath] = useState("~/code/");
  const [name, setName] = useState("");
  const [create, setCreate] = useState(false);
  const [dirs, setDirs] = useState<DirEntry[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      hub.dirs(path).then((r) => setDirs(r.entries), () => setDirs([]));
    }, 150);
    return () => clearTimeout(t);
  }, [path]);

  const add = async () => {
    setBusy(true);
    let id: string | null = null;
    if (await run(async () => (id = (await hub.addProject(path, name, create)).projectId ?? null), "Progetto aggiunto")) onAdded ? onAdded(id) : close();
    setBusy(false);
  };
  const folder = path.replace(/\/+$/, "").split("/").pop() ?? "";

  return (
    <Sheet title="Aggiungi progetto" onClose={close}>
      <div className="sheet-label">Cartella sul Mac</div>
      <input
        className="field mono"
        value={path}
        onChange={(e) => setPath(e.target.value)}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        inputMode="url"
      />
      <div className="dir-list">
        {dirs.slice(0, 30).map((d) => (
          <button key={d.path} className="file-row" onClick={() => setPath(d.display + "/")}>
            <span className="file-icon">▸</span>
            <span className="file-name">{d.name}</span>
          </button>
        ))}
      </div>
      <div className="sheet-label">Nome (facoltativo)</div>
      <input className="field" value={name} placeholder={folder || "nome del progetto"} onChange={(e) => setName(e.target.value)} />
      <label className="check">
        <input type="checkbox" checked={create} onChange={(e) => setCreate(e.target.checked)} /> Crea la cartella se non esiste
      </label>
      <div className="sheet-row">
        <button className="btn" onClick={close}>
          Annulla
        </button>
        <button className="btn primary" disabled={busy || path.replace(/\/+$/, "").length < 2} onClick={add}>
          Aggiungi
        </button>
      </div>
    </Sheet>
  );
}
