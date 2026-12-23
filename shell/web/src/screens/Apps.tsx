import { useEffect, useMemo, useRef, useState } from "react";
import { cell, onCell, type App as AppInfo } from "../bridge";
import { Icon } from "../icons";

function useApps() {
  const [apps, setApps] = useState<AppInfo[]>(() => cell.apps());
  useEffect(() => onCell("apps", () => setApps(cell.apps())), []);
  return apps;
}

function AppIcon({ app }: { app: AppInfo }) {
  const [src, setSrc] = useState("");
  const ref = useRef<HTMLButtonElement>(null);
  // Le icone arrivano da Android una a una: si caricano solo quando entrano nello schermo
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        setSrc(cell.icon(app.pkg));
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [app.pkg]);

  return (
    <button ref={ref} className="app" onClick={() => cell.launch(app.pkg)}>
      {src ? <img src={src} alt="" /> : <span className="placeholder">{app.label[0]}</span>}
      <span className="label">{app.label}</span>
    </button>
  );
}

export function Apps({ back }: { back: () => void }) {
  const apps = useApps();
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? apps.filter((a) => a.label.toLowerCase().includes(q)) : apps;
  }, [apps, query]);

  return (
    <>
      <header className="session-head">
        <button className="back" onClick={back} aria-label="Indietro">
          <Icon name="back" size={22} />
        </button>
        <input
          className="search"
          placeholder="Cerca app"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && shown[0] && cell.launch(shown[0].pkg)}
        />
      </header>
      <main className="scroll grid">
        {shown.map((a) => (
          <AppIcon key={a.pkg} app={a} />
        ))}
      </main>
    </>
  );
}
