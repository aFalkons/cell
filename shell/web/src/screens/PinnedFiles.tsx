// I file fissati di un progetto, in home: righe come quelle delle sessioni, dopo le sessioni del progetto.
// Tocco: si apre la pagina del file. Pressione lunga: apri la cartella o togli dalla home.
import { useState } from "react";
import type { View } from "../App";
import { Icon } from "../icons";
import { pins, type Pin } from "../pins";
import { ActionSheet, useLongPress, useToast } from "../ui";
import { fileIcon } from "./Files";
import "../styles/pins.css";

const parts = (path: string) => ({ name: path.split("/").pop() ?? path, dir: path.split("/").slice(0, -1).join("/") });

export function PinnedFiles({ list, go }: { list: Pin[]; go: (v: View) => void }) {
  const [menu, setMenu] = useState<Pin | null>(null);
  const toast = useToast();
  if (!list.length) return null;
  const open = (p: Pin) => go({ name: "files", projectId: p.projectId, dir: parts(p.path).dir || undefined, file: p.path });
  return (
    <div className="pins" role="list" aria-label="File fissati">
      {list.map((p) => (
        <PinRow key={p.path} p={p} open={() => open(p)} menu={() => setMenu(p)} />
      ))}
      {menu && (
        <ActionSheet
          title={parts(menu.path).name}
          subtitle={menu.path}
          onClose={() => setMenu(null)}
          actions={[
            { label: "Apri", icon: "open", onPick: () => open(menu) },
            { label: "Apri la cartella", icon: "folder", onPick: () => go({ name: "files", projectId: menu.projectId, dir: parts(menu.path).dir || undefined }) },
            {
              label: "Togli dalla home",
              icon: "pin",
              onPick: () => {
                pins.remove(menu.projectId, menu.path);
                toast("Tolto dalla home");
              },
            },
          ]}
        />
      )}
    </div>
  );
}

function PinRow({ p, open, menu }: { p: Pin; open: () => void; menu: () => void }) {
  const press = useLongPress(menu, open);
  const { name, dir } = parts(p.path);
  return (
    <button className="row pin-row" role="listitem" {...press} aria-label={`Apri ${p.path}`}>
      <span className="pin-icon">
        <Icon name={fileIcon(name)} size={18} />
      </span>
      <span className="row-body">
        <span className="row-title">{name}</span>
        <span className="row-meta">File fissato · {dir || "cartella principale"}</span>
      </span>
      <Icon name="pin" size={14} className="pin-mark" />
    </button>
  );
}
