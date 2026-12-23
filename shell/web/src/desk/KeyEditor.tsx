// L'editor di un tasto della Plancia, a tutto schermo sul telefono girato: a sinistra l'anteprima, il nome, il
// colore; a destra cosa fa. Le app e i Comandi Rapidi si scelgono da una lista (niente da scrivere); si scrive solo
// per siti e comandi. Nome e icona si riempiono da soli finché non li cambi tu.
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useInventory } from "../hub";
import { Icon, type IconName } from "../icons";
import { useBackLayer } from "../ui";
import { KEY_SYMBOLS, KeyFace } from "./KeyFace";
import { PATTERNS } from "./widgets";
import { KEY_COLORS, appIconUrl, deckApi, newId, type Action, type Deck, type Key, type KeyIcon, type MacApp } from "./deckApi";

type Type = Action["type"];
const TYPES: { t: Type; label: string; icon: IconName; hint: string; tone: string }[] = [
  { t: "app", label: "App del Mac", icon: "apps", hint: "Apre o porta davanti", tone: "#5ec8f2" },
  { t: "url", label: "Sito o link", icon: "globe", hint: "https, obsidian:, raycast:…", tone: "#7c8cff" },
  { t: "shortcut", label: "Comando Rapido", icon: "zap", hint: "Dall'app Comandi Rapidi", tone: "#c084fc" },
  { t: "command", label: "Comando", icon: "terminal", hint: "Uno script nel terminale", tone: "#4ade80" },
  { t: "media", label: "Musica", icon: "music", hint: "Play, avanti, casuale…", tone: "#ff7eb6" },
  { t: "volume", label: "Volume", icon: "volume", hint: "Su, giù, muto", tone: "#ffb14e" },
  { t: "mic", label: "Microfono", icon: "mic", hint: "Acceso o spento", tone: "#ff6b6b" },
  { t: "system", label: "Mac e schermo", icon: "monitor", hint: "Blocca, Exposé, scrivania…", tone: "#8fa3bf" },
  { t: "brightness", label: "Luminosità", icon: "sun", hint: "Più o meno luce", tone: "#facc15" },
  { t: "agent-new", label: "Nuovo agente", icon: "agent", hint: "In un progetto", tone: "#e08a68" },
  { t: "agent-prompt", label: "Messaggio a un agente", icon: "send", hint: "Un prompt pronto", tone: "#e08a68" },
  { t: "page", label: "Vai a una pagina", icon: "grid", hint: "Fra le pagine dei Tasti", tone: "#5ec8f2" },
];

/** Le emoji che si usano di più per un tasto, a portata di dito. */
const QUICK_EMOJI = ["🚀", "🔥", "⭐", "💡", "🎧", "☕", "📦", "🧪", "🛠️", "📝", "🎯", "🧠", "🐞", "✅", "🌙", "🎮"];

/** Bozza dell'azione: i campi di tutti i tipi, così cambiando tipo non si perde quello che hai scritto. */
type Draft = {
  type: Type;
  app: MacApp | null;
  url: string;
  shortcut: string;
  command: string;
  cwd: string;
  media: Extract<Action, { type: "media" }>["what"];
  volume: Extract<Action, { type: "volume" }>["what"];
  system: Extract<Action, { type: "system" }>["what"];
  brightness: "up" | "down";
  projectId: string;
  agentId: string;
  sessionId: string;
  text: string;
  mode: "send" | "queue";
  pageId: string;
};

function draftOf(a: Action | undefined): Draft {
  const d: Draft = { type: "app", app: null, url: "", shortcut: "", command: "", cwd: "", media: "toggle", volume: "up", system: "displaySleep", brightness: "up", projectId: "", agentId: "claude", sessionId: "", text: "", mode: "send", pageId: "" };
  if (!a) return d;
  d.type = a.type;
  if (a.type === "app") d.app = { bundleId: a.bundleId, name: a.name };
  if (a.type === "url") d.url = a.url;
  if (a.type === "shortcut") d.shortcut = a.name;
  if (a.type === "command") (d.command = a.command), (d.cwd = a.cwd ?? "");
  if (a.type === "media") d.media = a.what;
  if (a.type === "volume") d.volume = a.what;
  if (a.type === "system") d.system = a.what;
  if (a.type === "brightness") d.brightness = a.what;
  if (a.type === "agent-new") (d.projectId = a.projectId), (d.agentId = a.agentId);
  if (a.type === "agent-prompt") (d.sessionId = a.sessionId), (d.text = a.text), (d.mode = a.mode);
  if (a.type === "page") d.pageId = a.pageId;
  return d;
}

/** L'azione pronta, oppure il motivo per cui manca ancora qualcosa. */
function actionOf(d: Draft): Action | string {
  switch (d.type) {
    case "app":
      return d.app ? { type: "app", bundleId: d.app.bundleId, name: d.app.name } : "Scegli un'app";
    case "url":
      return /^[a-z][a-z0-9+.-]*:\S+$/i.test(d.url.trim()) ? { type: "url", url: d.url.trim() } : "Scrivi l'indirizzo intero (https://…)";
    case "shortcut":
      return d.shortcut ? { type: "shortcut", name: d.shortcut } : "Scegli un Comando Rapido";
    case "command":
      if (!d.command.trim()) return "Scrivi il comando";
      if (d.cwd.trim() && !/^[/~]/.test(d.cwd.trim())) return "La cartella va scritta per intero (/… o ~/…)";
      return { type: "command", command: d.command.trim(), ...(d.cwd.trim() ? { cwd: d.cwd.trim() } : {}) };
    case "media":
      return { type: "media", what: d.media };
    case "volume":
      return { type: "volume", what: d.volume };
    case "mic":
      return { type: "mic" };
    case "system":
      return { type: "system", what: d.system };
    case "brightness":
      return { type: "brightness", what: d.brightness };
    case "agent-new":
      return d.projectId && d.agentId ? { type: "agent-new", projectId: d.projectId, agentId: d.agentId } : "Scegli il progetto";
    case "agent-prompt":
      if (!d.sessionId) return "Scegli l'agente";
      return d.text.trim() ? { type: "agent-prompt", sessionId: d.sessionId, text: d.text.trim(), mode: d.mode } : "Scrivi il messaggio";
    case "page":
      return d.pageId ? { type: "page", pageId: d.pageId } : "Scegli la pagina";
  }
}

const MEDIA = {
  toggle: ["Play / pausa", "play"],
  previous: ["Indietro", "prev"],
  next: ["Avanti", "next"],
  back15: ["−15 secondi", "prev"],
  skip15: ["+15 secondi", "next"],
  shuffle: ["Casuale", "refresh"],
  repeat: ["Ripeti", "refresh"],
} as const;
const VOLUME = { down: ["Volume −", "volume"], up: ["Volume +", "volume"], mute: ["Muto", "volumeOff"], panic: ["Muto totale", "micOff"] } as const;
const SYSTEM = {
  lock: ["Blocca il Mac", "lock"],
  displaySleep: ["Spegni schermo", "monitor"],
  mission: ["Mission Control", "grid"],
  expose: ["App Exposé", "layers"],
  desktop: ["Mostra scrivania", "monitor"],
  launchpad: ["Launchpad", "apps"],
  sleep: ["Stop", "moon"],
} as const;
const BRIGHT = { up: ["Luminosità +", "sun"], down: ["Luminosità −", "sun"] } as const;

export function KeyEditor({
  deck,
  pageId,
  initial,
  sizes = [[1, 1]],
  size: initialSize = [1, 1],
  onClose,
  onSave,
}: {
  deck: Deck;
  pageId: string;
  initial: Key | null;
  /** misure che stanno in quel punto della griglia (tasto grande) */
  sizes?: [number, number][];
  size?: [number, number];
  onClose: () => void;
  onSave: (k: Key | null, size?: [number, number]) => void;
}) {
  useBackLayer(onClose);
  const { inv } = useInventory();
  const [d, setD] = useState<Draft>(() => draftOf(initial?.action));
  const [label, setLabel] = useState(initial?.label ?? "");
  const [color, setColor] = useState<string | undefined>(initial?.color);
  const [hold, setHold] = useState(!!initial?.hold);
  const [icon, setIcon] = useState<KeyIcon | null>(initial ? initial.icon : null);
  const [size, setSize] = useState<[number, number]>(initialSize);
  const [pattern, setPattern] = useState(initial?.pattern ?? "");
  // un tasto nuovo parte da cosa fa; uno esistente dall'aspetto (di solito si ritocca quello)
  const [tab, setTab] = useState<"action" | "look">(initial ? "look" : "action");
  // nome, icona e "tieni premuto" seguono l'azione finché non li tocchi tu
  const [ownLabel, setOwnLabel] = useState(!!initial);
  const [ownIcon, setOwnIcon] = useState(!!initial);
  const [ownHold, setOwnHold] = useState(!!initial);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));

  const projects = inv?.projects ?? [];
  const sessions = (inv?.sessions ?? []).filter((s) => s.agent && s.kind !== "terminal");
  const agentKinds = inv?.agents?.length ? inv.agents : [{ id: "claude", name: "Claude" }];
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? "";

  const auto = useMemo((): { label: string; icon: KeyIcon; hold: boolean } => {
    const sym = (name: string): KeyIcon => ({ kind: "symbol", name });
    switch (d.type) {
      case "app":
        return { label: d.app?.name ?? "", icon: d.app ? { kind: "app", bundleId: d.app.bundleId } : sym("apps"), hold: false };
      case "url": {
        let host = "";
        try {
          host = new URL(d.url.trim()).hostname.replace(/^www\./, "");
        } catch {
          /* indirizzo ancora a metà */
        }
        return { label: host, icon: sym("globe"), hold: false };
      }
      case "shortcut":
        return { label: d.shortcut, icon: sym("zap"), hold: false };
      case "command":
        return { label: d.command.trim().split(/\s+/).slice(0, 3).join(" ").slice(0, 24), icon: sym("terminal"), hold: true };
      case "media":
        return { label: MEDIA[d.media][0], icon: sym(MEDIA[d.media][1]), hold: false };
      case "volume":
        return { label: VOLUME[d.volume][0], icon: sym(VOLUME[d.volume][1]), hold: false };
      case "mic":
        return { label: "Microfono", icon: sym("mic"), hold: false };
      case "system":
        // le azioni che spengono o bloccano si tengono premute; le viste della Dock no
        return { label: SYSTEM[d.system][0], icon: sym(SYSTEM[d.system][1]), hold: ["displaySleep", "sleep", "lock"].includes(d.system) };
      case "brightness":
        return { label: BRIGHT[d.brightness][0], icon: sym(BRIGHT[d.brightness][1]), hold: false };
      case "agent-new":
        return { label: d.projectId ? `${agentKinds.find((a) => a.id === d.agentId)?.name ?? "Agente"} · ${projectName(d.projectId)}`.slice(0, 40) : "", icon: sym("agent"), hold: false };
      case "agent-prompt":
        return { label: d.text.trim().slice(0, 24), icon: sym("send"), hold: false };
      case "page":
        return { label: deck.pages.find((p) => p.id === d.pageId)?.name ?? "", icon: sym("grid"), hold: false };
    }
  }, [d, deck, projects, agentKinds]); // eslint-disable-line react-hooks/exhaustive-deps

  const shownLabel = ownLabel ? label : auto.label;
  const shownIcon = ownIcon && icon ? icon : auto.icon;
  const shownHold = ownHold ? hold : auto.hold;
  const a = actionOf(d);
  const key: Key | null =
    typeof a === "string" ? null : { id: initial?.id ?? newId("k"), label: shownLabel.trim().slice(0, 40), icon: shownIcon, action: a, ...(color ? { color } : {}), ...(pattern ? { pattern } : {}), ...(shownHold ? { hold: true } : {}) };
  const preview: Key = key ?? { id: "preview", label: shownLabel, icon: shownIcon, action: { type: "mic" }, color };

  return createPortal(
    <div className="ke-backdrop" role="dialog" aria-label={initial ? "Modifica il tasto" : "Nuovo tasto"}>
      <div className="ke-panel ke2">
        <aside className="ke2-side">
          <div className="ke-head">
            <button className="ke-x" onClick={onClose} aria-label="Chiudi senza salvare">
              <Icon name="close" size={20} />
            </button>
            <b>{initial ? "Modifica il tasto" : "Nuovo tasto"}</b>
          </div>
          {/* l'anteprima vera, su un pezzo di pagina: come apparirà fra gli altri tasti */}
          <div className="ke2-stage">
            <span
              className={`dk-key${color ? " colored" : ""}${pattern ? ` patterned pat-${pattern}` : ""}${shownHold ? " hold" : ""}`}
              style={{ ...(color ? ({ "--key": color } as CSSProperties) : {}), aspectRatio: `${size[0] * 1.2} / ${size[1]}` }}
            >
              <KeyFace k={preview} />
              {shownHold && <i className="dk-key-hold" aria-hidden />}
            </span>
          </div>
          <input
            className="field ke2-name"
            value={shownLabel}
            maxLength={40}
            placeholder="Nome del tasto"
            aria-label="Nome del tasto"
            onChange={(e) => {
              setOwnLabel(true);
              setLabel(e.target.value);
            }}
          />
          {typeof a === "string" && <span className="ke-missing">{a}</span>}
          <div className="ke2-actions">
            {initial && (
              <button className="ke2-del" onClick={() => onSave(null)} aria-label="Elimina il tasto">
                <Icon name="close" size={18} />
              </button>
            )}
            <button className="btn primary ke2-save" disabled={!key} onClick={() => key && onSave(key, size)}>
              <Icon name="check" size={18} />
              Salva
            </button>
          </div>
        </aside>

        <section className="ke2-main">
          <div className="ke2-tabs" role="tablist">
            <button role="tab" aria-selected={tab === "action"} className={tab === "action" ? "on" : ""} onClick={() => setTab("action")}>
              <Icon name="zap" size={16} /> Azione
            </button>
            <button role="tab" aria-selected={tab === "look"} className={tab === "look" ? "on" : ""} onClick={() => setTab("look")}>
              <Icon name="palette" size={16} /> Aspetto
            </button>
          </div>

          {tab === "action" ? (
            <div className="ke2-scroll">
              <div className="ke2-types">
                {TYPES.map((t) => (
                  <button key={t.t} className={`ke2-type${d.type === t.t ? " on" : ""}`} style={{ "--tc": t.tone } as CSSProperties} onClick={() => set({ type: t.t })}>
                    <span className="ke2-type-icon">
                      <Icon name={t.icon} size={18} />
                    </span>
                    <span className="ke2-type-text">
                      <b>{t.label}</b>
                      <small>{t.hint}</small>
                    </span>
                  </button>
                ))}
              </div>
              <div className="ke-params ke2-params">
            {d.type === "app" && <AppPicker value={d.app} onPick={(app) => set({ app })} />}
            {d.type === "url" && <input className="field" inputMode="url" autoCapitalize="off" value={d.url} placeholder="https://… oppure obsidian://…" onChange={(e) => set({ url: e.target.value })} />}
            {d.type === "shortcut" && <ShortcutPicker value={d.shortcut} onPick={(shortcut) => set({ shortcut })} />}
            {d.type === "command" && (
              <>
                <textarea className="field mono ke-command" value={d.command} placeholder="npm run deploy" autoCapitalize="off" spellCheck={false} onChange={(e) => set({ command: e.target.value })} />
                <input className="field mono" value={d.cwd} placeholder="cartella (vuota = la tua home)" autoCapitalize="off" spellCheck={false} onChange={(e) => set({ cwd: e.target.value })} />
                {projects.length > 0 && (
                  <div className="ke-chips">
                    {projects.map((p) => (
                      <button key={p.id} className={`chip${d.cwd === p.path ? " on" : ""}`} onClick={() => set({ cwd: p.path })}>
                        {p.name}
                      </button>
                    ))}
                  </div>
                )}
                <p className="ke-hint">Gira sul Mac in una shell di login (zsh), con il PATH del Terminale. L'esito arriva qui; se dopo un minuto gira ancora, continua da solo.</p>
              </>
            )}
            {d.type === "media" && <Choice value={d.media} options={Object.entries(MEDIA).map(([k, v]) => [k, v[0], v[1]])} onPick={(media) => set({ media: media as Draft["media"] })} />}
            {d.type === "volume" && <Choice value={d.volume} options={Object.entries(VOLUME).map(([k, v]) => [k, v[0], v[1]])} onPick={(volume) => set({ volume: volume as Draft["volume"] })} />}
            {d.type === "mic" && <p className="ke-hint">Spegne e riaccende il microfono del Mac. Il tasto diventa rosso quando è spento.</p>}
            {d.type === "system" && <Choice value={d.system} options={Object.entries(SYSTEM).map(([k, v]) => [k, v[0], v[1]])} onPick={(system) => set({ system: system as Draft["system"] })} />}
            {d.type === "brightness" && <Choice value={d.brightness} options={Object.entries(BRIGHT).map(([k, v]) => [k, v[0], v[1]])} onPick={(brightness) => set({ brightness: brightness as Draft["brightness"] })} />}
            {d.type === "agent-new" && (
              <>
                <div className="ke-sub">Progetto</div>
                <div className="ke-chips">
                  {projects.map((p) => (
                    <button key={p.id} className={`chip${d.projectId === p.id ? " on" : ""}`} onClick={() => set({ projectId: p.id })}>
                      {p.name}
                    </button>
                  ))}
                </div>
                <div className="ke-sub">Agente</div>
                <div className="ke-chips">
                  {agentKinds.map((ag) => (
                    <button key={ag.id} className={`chip${d.agentId === ag.id ? " on" : ""}`} onClick={() => set({ agentId: ag.id })}>
                      {ag.name}
                    </button>
                  ))}
                </div>
              </>
            )}
            {d.type === "agent-prompt" && (
              <>
                <div className="ke-sub">A chi</div>
                <div className="ke-list">
                  {sessions.map((s) => (
                    <button key={s.id} className={`ke-row${d.sessionId === s.id ? " on" : ""}`} onClick={() => set({ sessionId: s.id })}>
                      <b>{s.title || "Sessione senza titolo"}</b>
                      <small>{projectName(s.projectId)}</small>
                    </button>
                  ))}
                  {!sessions.length && <p className="ke-hint">Nessun agente aperto sul Mac.</p>}
                </div>
                <textarea className="field ke-command" value={d.text} placeholder="Il messaggio da mandare" onChange={(e) => set({ text: e.target.value })} />
                <Choice
                  value={d.mode}
                  options={[
                    ["send", "Subito", "send"],
                    ["queue", "Dopo il turno", "history"],
                  ]}
                  onPick={(mode) => set({ mode: mode as Draft["mode"] })}
                />
              </>
            )}
            {d.type === "page" && (
              <div className="ke-chips">
                {deck.pages
                  .filter((p) => p.id !== pageId)
                  .map((p) => (
                    <button key={p.id} className={`chip${d.pageId === p.id ? " on" : ""}`} onClick={() => set({ pageId: p.id })}>
                      {p.name}
                    </button>
                  ))}
                {deck.pages.length < 2 && <p className="ke-hint">C'è una pagina sola: aggiungine un'altra con "Modifica" → +.</p>}
              </div>
            )}
          </div>

            </div>
          ) : (
            <div className="ke2-scroll">
              <div className="ke-section-title">Colore</div>
              <div className="ke-colors ke2-colors" role="radiogroup" aria-label="Colore">
                <button className={`ke-color none${!color ? " on" : ""}`} onClick={() => setColor(undefined)} aria-label="Nessun colore" />
                {KEY_COLORS.map((c) => (
                  <button key={c} className={`ke-color${color === c ? " on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Colore ${c}`} />
                ))}
              </div>

              <div className="ke-section-title">Motivo</div>
              <div className="ke2-patterns">
                {PATTERNS.map(([k, label]) => (
                  <button key={k || "none"} className={`ke2-pattern${pattern === k ? " on" : ""}`} onClick={() => setPattern(k)}>
                    <span className={`dk-key${color ? " colored" : ""}${k ? ` patterned pat-${k}` : ""}`} style={color ? ({ "--key": color } as CSSProperties) : undefined} />
                    {label}
                  </button>
                ))}
              </div>

              <div className="ke-section-title">Icona</div>
              <div className="ke2-emoji">
                {d.type === "app" && d.app && (
                  <button className={`ke-icon${shownIcon.kind === "app" ? " on" : ""}`} onClick={() => (setOwnIcon(true), setIcon({ kind: "app", bundleId: d.app!.bundleId }))} aria-label="Icona dell'app">
                    <img src={appIconUrl(d.app.bundleId)} alt="" />
                  </button>
                )}
                {QUICK_EMOJI.map((e) => (
                  <button key={e} className={`ke-icon emoji${shownIcon.kind === "emoji" && shownIcon.text === e ? " on" : ""}`} onClick={() => (setOwnIcon(true), setIcon({ kind: "emoji", text: e }))} aria-label={e}>
                    {e}
                  </button>
                ))}
                <input
                  className="field ke-emoji"
                  placeholder="altra…"
                  maxLength={8}
                  value={shownIcon.kind === "emoji" && !QUICK_EMOJI.includes(shownIcon.text) ? shownIcon.text : ""}
                  onChange={(e) => {
                    const text = e.target.value.trim();
                    setOwnIcon(!!text);
                    setIcon(text ? { kind: "emoji", text } : null);
                  }}
                />
              </div>
              <div className="ke-icons">
                {KEY_SYMBOLS.map((n) => (
                  <button key={n} className={`ke-icon${shownIcon.kind === "symbol" && shownIcon.name === n ? " on" : ""}`} onClick={() => (setOwnIcon(true), setIcon({ kind: "symbol", name: n }))} aria-label={n}>
                    <Icon name={n} size={20} />
                  </button>
                ))}
              </div>

              {sizes.length > 1 && (
                <>
                  <div className="ke-section-title">Misura</div>
                  <div className="ke-sizes" role="radiogroup" aria-label="Misura del tasto">
                    {sizes.map(([w, h]) => (
                      <button key={`${w}x${h}`} className={`chip${size[0] === w && size[1] === h ? " on" : ""}`} onClick={() => setSize([w, h])}>
                        {w === 1 && h === 1 ? "Normale" : `${w} × ${h}`}
                      </button>
                    ))}
                  </div>
                </>
              )}

              <button
                className={`ke-switch ke2-hold${shownHold ? " on" : ""}`}
                role="switch"
                aria-checked={shownHold}
                onClick={() => {
                  setOwnHold(true);
                  setHold(!shownHold);
                }}
              >
                <i />
                <span className="ke2-hold-text">
                  Tieni premuto per eseguire
                  <small>per i tasti delicati: niente partenze per sbaglio</small>
                </span>
              </button>
            </div>
          )}
        </section>
      </div>
    </div>,
    document.body,
  );
}

function Choice({ value, options, onPick }: { value: string; options: (readonly [string, string, string])[]; onPick: (v: string) => void }) {
  return (
    <div className="ke-choice">
      {options.map(([k, label, icon]) => (
        <button key={k} className={`ke-type${value === k ? " on" : ""}`} onClick={() => onPick(k)}>
          <Icon name={icon as IconName} size={16} />
          {label}
        </button>
      ))}
    </div>
  );
}

function AppPicker({ value, onPick }: { value: MacApp | null; onPick: (a: MacApp) => void }) {
  const [apps, setApps] = useState<MacApp[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    deckApi.apps().then(setApps, (e) => setError(e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message));
  }, []);
  const shown = (apps ?? []).filter((a) => !q.trim() || a.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <input className="field" value={q} placeholder="Cerca un'app" onChange={(e) => setQ(e.target.value)} />
      {error && <p className="ke-hint err">{error}</p>}
      {!apps && !error && <p className="ke-hint">Chiedo al Mac le app installate…</p>}
      <div className="ke-apps">
        {shown.map((a) => (
          <button key={a.bundleId} className={`ke-app${value?.bundleId === a.bundleId ? " on" : ""}`} onClick={() => onPick(a)}>
            <img src={appIconUrl(a.bundleId)} alt="" loading="lazy" />
            <span>{a.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function ShortcutPicker({ value, onPick }: { value: string; onPick: (s: string) => void }) {
  const [list, setList] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    deckApi.shortcuts().then(setList, (e) => setError(e instanceof TypeError ? "Mac non raggiungibile" : (e as Error).message));
  }, []);
  return (
    <>
      {error && <p className="ke-hint err">{error}</p>}
      {!list && !error && <p className="ke-hint">Chiedo al Mac i Comandi Rapidi…</p>}
      {list && !list.length && <p className="ke-hint">Nessun Comando Rapido: creane uno nell'app Comandi Rapidi del Mac e torna qui.</p>}
      <div className="ke-list">
        {list?.map((s) => (
          <button key={s} className={`ke-row${value === s ? " on" : ""}`} onClick={() => onPick(s)}>
            <b>{s}</b>
          </button>
        ))}
      </div>
      <p className="ke-hint">Un Comando Rapido può fare quasi tutto sul Mac (anche premere tasti e scrivere testo) con i suoi permessi.</p>
    </>
  );
}
