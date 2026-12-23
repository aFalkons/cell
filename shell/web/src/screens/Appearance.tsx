// Aspetto (#/aspetto): sfondo, colore, icone, densità. Ogni scelta si vede subito
// su tutta l'interfaccia, anteprima in cima compresa, e resta su questo dispositivo (appearance.ts).
import type { CSSProperties, ReactNode } from "react";
import { ACCENTS, navSideOf, THEMES, useAppearance, type NavSide } from "../appearance";
import { Icon } from "../icons";
import { useFormFactor } from "../platform";
import { IconButton, ScreenHeader, useToast } from "../ui";

/** Uno schermo in orizzontale in piccolo, con la barra sul lato scelto */
const navSample = (side: NavSide) => <span className={`ap-nav ap-nav-${side}`} aria-hidden />;

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="ap-section">
      <div className="ap-title">{title}</div>
      {hint && <div className="ap-hint">{hint}</div>}
      {children}
    </section>
  );
}

function Choice<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string; hint?: string; sample?: ReactNode; style?: CSSProperties }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="ap-choices" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((o) => (
        <button key={String(o.value)} className={`ap-choice${o.value === value ? " on" : ""}`} style={o.style} onClick={() => onChange(o.value)} aria-pressed={o.value === value}>
          {o.sample}
          <span className="ap-choice-label">{o.label}</span>
          {o.hint && <small>{o.hint}</small>}
        </button>
      ))}
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="ap-toggle">
      <span>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** Un pezzo di home finto, fatto con le classi vere: mostra subito l'effetto di ogni scelta. */
function Preview() {
  return (
    <div className="ap-preview" aria-hidden>
      <div className="home-head">
        <span className="search">Cerca sessioni</span>
        <span className="pc-tool pc-done">
          <Icon name="plus" size={22} />
        </span>
        <span className="pc-tool">
          <Icon name="settings" size={20} />
        </span>
      </div>
      <div className="home-filters">
        <span className="chip count on">
          Tutte <b>4</b>
        </span>
        <span className="chip count info">
          Ti aspettano <b>1</b>
        </span>
      </div>
      <div className="row ind-working">
        <span className="dot" />
        <span className="row-body">
          <span className="row-title">Sessione d'esempio</span>
          <span className="row-meta">Claude · al lavoro</span>
        </span>
      </div>
      <div className="row ind-attention">
        <span className="dot" />
        <span className="row-body">
          <span className="row-title">Un'altra sessione</span>
          <span className="row-meta">Codex · ha finito</span>
        </span>
      </div>
    </div>
  );
}

export function Appearance({ back }: { back: () => void }) {
  const { appearance: a, set, reset } = useAppearance();
  const ff = useFormFactor();
  const toast = useToast();
  const restore = () => {
    reset();
    toast("Aspetto predefinito");
  };
  return (
    <>
      <ScreenHeader back={back} title="Aspetto" meta="vale solo su questo dispositivo" actions={<IconButton icon="refresh" label="Rimetti l'aspetto predefinito" onClick={restore} />} />
      <main className="scroll ap">
        <Preview />

        <Section title="Sfondo">
          <div className="ap-themes">
            {THEMES.map((t) => (
              <button key={t.id} className={`ap-theme${a.theme === t.id ? " on" : ""}`} style={{ background: t.preview }} onClick={() => set({ theme: t.id })} aria-pressed={a.theme === t.id}>
                {a.theme === t.id && (
                  <span className="ap-check">
                    <Icon name="check" size={14} />
                  </span>
                )}
                <span className="ap-theme-name">{t.name}</span>
                <small>{t.hint}</small>
              </button>
            ))}
          </div>
        </Section>

        <Section title="Colore" hint="bottoni, link, notifiche da guardare">
          <div className="ap-swatches">
            {ACCENTS.map((c) => (
              <button key={c.value} className={`ap-swatch${a.accent === c.value ? " on" : ""}`} onClick={() => set({ accent: c.value })} aria-pressed={a.accent === c.value} aria-label={c.name}>
                <span style={{ background: c.value }}>{a.accent === c.value && <Icon name="check" size={18} />}</span>
                <small>{c.name}</small>
              </button>
            ))}
          </div>
        </Section>

        <Section title="Icone">
          <div className="ap-sub">Tratto</div>
          <Choice
            value={a.stroke}
            onChange={(stroke) => set({ stroke })}
            options={[1.5, 2, 2.5].map((w, i) => ({
              value: w,
              label: ["Sottile", "Normale", "Marcato"][i],
              style: { "--icon-stroke": w } as CSSProperties,
              sample: (
                <span className="ap-icons">
                  <Icon name="agent" />
                  <Icon name="folder" />
                  <Icon name="branch" />
                </span>
              ),
            }))}
          />
          <div className="ap-sub">Forma dei bottoni</div>
          <Choice
            value={a.shape}
            onChange={(shape) => set({ shape })}
            options={[
              { value: "round" as const, label: "Tondi", sample: <span className="ap-shape" style={{ borderRadius: "50%" }}><Icon name="more" /></span> },
              { value: "squircle" as const, label: "Arrotondati", sample: <span className="ap-shape" style={{ borderRadius: "30%" }}><Icon name="more" /></span> },
            ]}
          />
        </Section>

        <Section title="Uso">
          <div className="ap-sub">Barra in orizzontale (si può anche trascinare)</div>
          <Choice
            value={navSideOf(a, ff)}
            onChange={(nav) => set({ nav })}
            options={[
              { value: "bottom" as const, label: "In basso", sample: navSample("bottom") },
              { value: "top" as const, label: "In alto", sample: navSample("top") },
              { value: "left" as const, label: "A sinistra", sample: navSample("left") },
              { value: "right" as const, label: "A destra", sample: navSample("right") },
            ]}
          />
          <div className="ap-sub">Densità delle liste</div>
          <Choice
            value={a.density}
            onChange={(density) => set({ density })}
            options={[
              { value: "comfy" as const, label: "Comoda", hint: "righe più alte" },
              { value: "compact" as const, label: "Compatta", hint: "più sessioni a schermo" },
            ]}
          />
          <Toggle label="Animazioni" hint="cambi di schermata, fogli, card" checked={a.motion} onChange={(motion) => set({ motion })} />
        </Section>

        <button className="btn ap-reset" onClick={restore}>
          Rimetti l'aspetto predefinito
        </button>
      </main>
    </>
  );
}
