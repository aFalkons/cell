// La pagina di un progetto (#/p/<id>): Git, azioni grandi (nuova sessione, terminale, file, modifiche,
// anteprima, prompt) e le sue sessioni. File, Git e Anteprima aperti da qui tornano qui con Indietro.
import { useState } from "react";
import type { View } from "../App";
import { hub, sitesOf, useInventory, useProjectsSummary, type Session } from "../hub";
import { Icon, type IconName } from "../icons";
import { IconButton, ScreenHeader, Skeleton, useRunner } from "../ui";
import { usePreview } from "./Ports";
import { NewSession, ProjectMenu, SessionList, SessionMenu, shortPath } from "./Sessions";

function Tile({ icon, label, sub, onClick, accent, disabled }: { icon: IconName; label: string; sub?: string; onClick: () => void; accent?: boolean; disabled?: boolean }) {
  return (
    <button className={`tile${accent ? " accent" : ""}`} onClick={onClick} disabled={disabled}>
      <Icon name={icon} size={22} />
      <span className="tile-label">{label}</span>
      {sub && <span className="tile-sub">{sub}</span>}
    </button>
  );
}

export function Project({ projectId, go, back }: { projectId: string; go: (v: View) => void; back: () => void }) {
  const { inv } = useInventory();
  const summary = useProjectsSummary()[projectId];
  const run = useRunner();
  const preview = usePreview();
  const [menu, setMenu] = useState<Session | null>(null);
  const [sheet, setSheet] = useState<"new" | "menu" | null>(null);
  const project = inv?.projects.find((p) => p.id === projectId);
  const sessions = (inv?.sessions ?? []).filter((s) => s.projectId === projectId);

  if (!project)
    return (
      <>
        <ScreenHeader back={back} title="Progetto" />
        {inv ? <p className="empty">Progetto non trovato sul Mac.</p> : <Skeleton rows={5} />}
      </>
    );

  const ports = sitesOf(summary);
  const dirty = summary?.dirty ?? 0;
  return (
    <>
      <ScreenHeader
        back={back}
        title={project.name}
        meta={shortPath(project.path)}
        actions={<IconButton icon="more" label="Menu del progetto" onClick={() => setSheet("menu")} />}
      />
      <main className="scroll project-page">
        {summary?.isRepo && (
          <button className="git-card" onClick={() => go({ name: "changes", projectId })}>
            <Icon name="branch" size={20} />
            <span className="git-card-body">
              <b>{summary.branch ?? "HEAD staccata"}</b>
              <small>
                {dirty ? `${dirty} ${dirty === 1 ? "file modificato" : "file modificati"}` : "tutto committato"}
                {summary.ahead > 0 && ` · ${summary.ahead} da mandare`}
                {summary.behind > 0 && ` · ${summary.behind} da prendere`}
              </small>
            </span>
            <Icon name="right" size={18} />
          </button>
        )}
        <div className="tiles">
          <Tile icon="plus" label="Nuova sessione" sub="scegli l'agente" accent onClick={() => setSheet("new")} />
          <Tile icon="terminal" label="Terminale" sub="shell nel progetto" onClick={() => run(() => hub.createTerminal(projectId), "Terminale aperto")} />
          <Tile icon="folder" label="File" sub="sfoglia e cerca" onClick={() => go({ name: "files", projectId })} />
          <Tile
            icon="branch"
            label="Git"
            sub={summary && !summary.isRepo ? "non è un repo Git" : dirty ? `${dirty} da committare` : "rami, storia, commit"}
            disabled={summary && !summary.isRepo}
            onClick={() => go({ name: "changes", projectId })}
          />
          <Tile
            icon="globe"
            label="Server"
            sub={ports.length ? ports.map((p) => `:${p}`).join(" ") : "nessun sito acceso"}
            onClick={() => (ports.length === 1 ? preview(ports[0]) : go({ name: "ports", projectId }))}
          />
          <Tile icon="search" label="Prompt" sub="cosa hai chiesto qui" onClick={() => go({ name: "find", project: project.path })} />
        </div>

        <div className="group-name pad">Sessioni · {sessions.length}</div>
        <SessionList sessions={sessions} open={(s) => go({ name: "session", id: s.id })} menu={setMenu} />
        {!sessions.length && <p className="empty small">Nessuna sessione aperta in questo progetto.</p>}
      </main>

      {menu && <SessionMenu s={menu} close={() => setMenu(null)} open={() => go({ name: "session", id: menu.id })} />}
      {sheet === "new" && inv && <NewSession inv={inv} projectId={projectId} close={() => setSheet(null)} />}
      {sheet === "menu" && (
        <ProjectMenu project={project} sessions={sessions} summary={summary} go={go} close={() => setSheet(null)} onNew={() => setSheet("new")} fromPage />
      )}
    </>
  );
}
