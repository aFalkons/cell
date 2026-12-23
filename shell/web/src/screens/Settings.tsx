// Impostazioni di Ghostex sul Mac: le stesse della finestra Settings dell'app desktop (`ghostex settings`).
// Schede, ricerca, avanzate nascoste per default; ogni cambio passa dall'app in esecuzione sul Mac.
import { useEffect, useMemo, useState } from "react";
import { hub, type Setting } from "../hub";
import { Icon } from "../icons";
import { IconButton, ScreenHeader, useToast } from "../ui";
import "./Settings.css";

function Control({ s, apply }: { s: Setting; apply: (value: unknown) => void }) {
  const [draft, setDraft] = useState(String(s.value ?? ""));
  useEffect(() => setDraft(String(s.value ?? "")), [s.value]);

  if (s.type === "boolean")
    return <input type="checkbox" className="switch" aria-label={s.title} checked={s.value === true} onChange={(e) => apply(e.target.checked)} />;
  if (s.options?.length)
    return (
      <select className="setting-select" value={String(s.value ?? "")} onChange={(e) => apply(s.type === "number" ? Number(e.target.value) : e.target.value)}>
        {s.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  const dirty = draft !== String(s.value ?? "");
  const save = () => dirty && apply(s.type === "number" ? Number(draft) : draft);
  return (
    <span className="setting-edit">
      <input
        className="setting-input"
        type={s.type === "number" ? "number" : "text"}
        inputMode={s.type === "number" ? "decimal" : "text"}
        min={s.min ?? undefined}
        max={s.max ?? undefined}
        step={s.step ?? undefined}
        value={draft}
        placeholder={s.masked ? "nascosto: scrivi per sostituire" : String(s.defaultValue ?? "")}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
      />
      {dirty && (
        <button className="setting-save" onClick={save} aria-label="Salva">
          ✓
        </button>
      )}
    </span>
  );
}

/** onAppearance e onDevices: l'aspetto (#/aspetto) e i dispositivi collegati (#/dispositivi), che sono cose di Cell e non di Ghostex. */
export function Settings({ back, onAppearance, onDevices }: { back: () => void; onAppearance?: () => void; onDevices?: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<{ tabs: { id: string; title: string; count: number }[]; settings: Setting[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [open, setOpen] = useState<string | null>(null); // descrizione aperta per intero

  const load = (fresh = false) =>
    hub.settings(fresh).then(
      (d) => {
        setData(d);
        setError(null);
        setTab((t) => t ?? d.tabs[0]?.id ?? null);
      },
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    load();
  }, []);

  const replace = (next: Setting | null, key: string, fallback: Setting) =>
    setData((d) => d && { ...d, settings: d.settings.map((x) => (x.key === key ? (next ?? fallback) : x)) });

  const apply = async (s: Setting, value: unknown) => {
    replace({ ...s, value, changed: true }, s.key, s); // subito; si torna indietro se il Mac dice di no
    try {
      const r = await hub.setSetting(s.key, value);
      replace(r.setting, s.key, s);
    } catch (e) {
      replace(s, s.key, s);
      toast((e as Error).message, true);
    }
  };
  const reset = async (s: Setting) => {
    try {
      const r = await hub.resetSetting(s.key);
      replace(r.setting, s.key, s);
      toast("Rimessa come predefinita");
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    if (!data) return [];
    return data.settings.filter(
      (s) =>
        (q ? `${s.title} ${s.subtitle} ${s.key}`.toLowerCase().includes(q) : s.tab === tab) && (advanced || !s.advanced || s.changed || !!q),
    );
  }, [data, tab, q, advanced]);
  // Raggruppate per sezione (o per scheda, quando si cerca)
  const groups = useMemo(() => {
    const out: { name: string; items: Setting[] }[] = [];
    for (const s of shown) {
      const name = q ? s.tabTitle : s.section;
      const g = out.find((x) => x.name === name);
      if (g) g.items.push(s);
      else out.push({ name, items: [s] });
    }
    return out;
  }, [shown, q]);

  return (
    <>
      <ScreenHeader title="Impostazioni" meta="Ghostex sul Mac" back={back} actions={<IconButton icon="refresh" label="Rileggi" onClick={() => load(true)} />} />
      {onAppearance && !query && (
        <button className="settings-phone" onClick={onAppearance}>
          <Icon name="palette" size={22} />
          <span>
            <b>Aspetto</b>
            <small>sfondo, colore, icone, densità</small>
          </span>
          <Icon name="right" size={18} />
        </button>
      )}
      {onDevices && !query && (
        <button className="settings-phone" onClick={onDevices}>
          <Icon name="lock" size={22} />
          <span>
            <b>Dispositivi</b>
            <small>chi può entrare: collegane uno o toglilo</small>
          </span>
          <Icon name="right" size={18} />
        </button>
      )}
      <input className="search" placeholder="Cerca un'impostazione" value={query} onChange={(e) => setQuery(e.target.value)} />
      {!q && (
        <div className="chips">
          {data?.tabs.map((t) => (
            <button key={t.id} className={`chip${t.id === tab ? " on" : ""}`} onClick={() => setTab(t.id)}>
              {t.title}
            </button>
          ))}
        </div>
      )}
      {error && <div className="banner">{error}</div>}
      <main className="scroll settings">
        {!data && !error && <p className="empty">Carico…</p>}
        {data && !shown.length && <p className="empty">{q ? "Nessuna impostazione trovata." : "Niente qui."}</p>}
        {groups.map((g) => (
          <section key={g.name} className="setting-group">
            {g.name && <div className="setting-group-name">{g.name}</div>}
            {g.items.map((s) => (
              <div key={s.key} className="setting">
                <button className="setting-text" onClick={() => setOpen(open === s.key ? null : s.key)}>
                  <span className="setting-title">
                    {s.title}
                    {s.changed && <span className="setting-dot" title="cambiata" />}
                  </span>
                  {s.subtitle && <span className={`setting-sub${open === s.key ? " open" : ""}`}>{s.subtitle}</span>}
                </button>
                <span className="setting-control">
                  <Control s={s} apply={(v) => apply(s, v)} />
                  {s.changed && (
                    <button className="setting-reset" onClick={() => reset(s)} aria-label="Rimetti il predefinito" title="Rimetti il predefinito">
                      ↺
                    </button>
                  )}
                </span>
              </div>
            ))}
          </section>
        ))}
        {data && (
          <label className="check advanced-toggle">
            <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} /> Mostra anche le avanzate
          </label>
        )}
      </main>
    </>
  );
}
