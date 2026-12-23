// "Nuovo" nella Plancia: la card in fondo alle altre (fra i progetti e dentro un progetto) e il foglio che apre.
// Prima scegli cosa: un agente o un progetto. Poi sono gli stessi fogli del verticale (NewSession, AddProjectSheet);
// aggiunto un progetto si passa subito a scegliere il suo primo agente.
import { useState } from "react";
import { useInventory, type Project } from "../hub";
import { Icon } from "../icons";
import { AddProjectSheet } from "../screens/AddProject";
import { NewSession } from "../screens/Sessions";
import { Sheet } from "../ui";

export function NewCard({ onOpen }: { onOpen: () => void }) {
  return (
    <button className="bd-card bd-new" onClick={onOpen} aria-label="Nuovo agente o nuovo progetto">
      <span className="bd-new-plus">
        <Icon name="plus" size={26} />
      </span>
      <b>Nuovo</b>
      <span className="bd-new-sub">agente o progetto</span>
    </button>
  );
}

/**
 * project: quello aperto nella Plancia, dove nasce l'agente; fuori dai progetti si sceglie nel foglio.
 * onProject: il progetto appena aggiunto; onCreated: la sessione appena nata (id null se l'hub non lo sa).
 */
export function NewSheet({
  project,
  close,
  onProject,
  onCreated,
}: {
  project: Project | null;
  close: () => void;
  onProject: (id: string) => void;
  onCreated: (projectId: string, sessionId: string | null) => void;
}) {
  const { inv } = useInventory();
  const [step, setStep] = useState<"choose" | "agent" | "project">("choose");
  const [added, setAdded] = useState<string | null>(null);
  if (step === "agent" && inv) return <NewSession inv={inv} projectId={added ?? project?.id} close={close} onCreated={onCreated} />;
  if (step === "project")
    return (
      <AddProjectSheet
        close={close}
        onAdded={(id) => {
          if (!id) return close();
          setAdded(id);
          onProject(id);
          setStep("agent");
        }}
      />
    );
  return (
    <Sheet title="Cosa aggiungi?" onClose={close}>
      <div className="new-choice">
        <button onClick={() => setStep("agent")}>
          <span className="new-icon">
            <Icon name="agent" size={24} />
          </span>
          <b>Nuovo agente</b>
          <span>{project ? `In ${project.name}: scegli quale` : "Scegli il progetto e quale agente"}</span>
        </button>
        <button onClick={() => setStep("project")}>
          <span className="new-icon folder">
            <Icon name="folderPlus" size={24} />
          </span>
          <b>Nuovo progetto</b>
          <span>Una cartella del Mac, anche da creare</span>
        </button>
      </div>
    </Sheet>
  );
}
