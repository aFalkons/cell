// Pressione lunga su un messaggio della chat: copia, rimetti nel composer, cita, salva il prompt.
// (Rewind: l'azione c'è nell'hub, ma Ghostex 10.45 non riesce a pilotare il /rewind di Claude Code 2.1.330
// — "Nothing was rewound" — quindi dal menu non si offre finché Ghostex non lo sistema.)
import { hub } from "../hub";
import { ActionSheet, useRunner, useToast } from "../ui";
import { copyText } from "./copy";
import { sendToComposer } from "./draft";
import type { Item } from "./useChat";

const quote = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n") + "\n\n";

export function MessageMenu({ sessionId, item, close }: { sessionId: string; item: Extract<Item, { kind: "user" | "assistant" }>; close: () => void }) {
  const toast = useToast();
  const run = useRunner();
  const copy = () => copyText(item.text) && toast("Copiato");
  const actions =
    item.kind === "user"
      ? [
          { label: "Copia", onPick: copy },
          { label: "Metti nel composer", onPick: () => sendToComposer(sessionId, item.text, "replace") },
          { label: "Salva prompt", onPick: () => run(() => hub.stash(sessionId, item.text), "Prompt salvato") },
        ]
      : [
          { label: "Copia", onPick: copy },
          { label: "Cita nella risposta", onPick: () => sendToComposer(sessionId, quote(item.text)) },
        ];
  return <ActionSheet title={item.kind === "user" ? "Il tuo messaggio" : "Risposta"} subtitle={item.text.slice(0, 140)} onClose={close} actions={actions} />;
}
