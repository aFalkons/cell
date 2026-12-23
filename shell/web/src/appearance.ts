// Aspetto del telefono: sfondo, colore, icone, densità. Vale solo su questo telefono (localStorage)
// e si applica come attributi data-* su <html> più qualche variabile CSS (styles/base.css, home.css).
import { createContext, useContext, useEffect, useState } from "react";
import type { FormFactor } from "./platform";

/** Il lato della barra delle sezioni nella Plancia (desk/NavBar.tsx) */
export type NavSide = "bottom" | "top" | "left" | "right";

export type Appearance = {
  theme: "aurora" | "tramonto" | "foresta" | "grafite" | "notte";
  accent: string;
  stroke: number;
  shape: "round" | "squircle";
  /** null: il lato di base (navSideOf) */
  nav: NavSide | null;
  density: "comfy" | "compact";
  motion: boolean;
};

export const DEFAULT_APPEARANCE: Appearance = {
  theme: "aurora",
  accent: "#5ec8f2",
  stroke: 2,
  shape: "round",
  nav: null,
  density: "comfy",
  motion: true,
};

/** Sfondi: l'anteprima è lo stesso gradiente della pagina, in piccolo. */
export const THEMES: { id: Appearance["theme"]; name: string; hint: string; preview: string }[] = [
  { id: "aurora", name: "Aurora", hint: "blu e viola", preview: "radial-gradient(120% 70% at 20% 0%, #12324a, transparent 65%), radial-gradient(90% 60% at 100% 100%, #2a1840, transparent 60%), #07090d" },
  { id: "tramonto", name: "Tramonto", hint: "rame e prugna", preview: "radial-gradient(120% 70% at 20% 0%, #4a2216, transparent 65%), radial-gradient(90% 60% at 100% 100%, #3d1433, transparent 60%), #0c0809" },
  { id: "foresta", name: "Foresta", hint: "verde scuro", preview: "radial-gradient(120% 70% at 20% 0%, #123a2c, transparent 65%), radial-gradient(90% 60% at 100% 100%, #2a3412, transparent 60%), #070b09" },
  { id: "grafite", name: "Grafite", hint: "grigio piatto", preview: "#16191e" },
  { id: "notte", name: "Notte", hint: "nero, consuma meno", preview: "#000" },
];

/** Colori d'accento chiari: il testo sopra resta scuro (--on-accent) e si legge su tutti. */
export const ACCENTS: { name: string; value: string }[] = [
  { name: "Cielo", value: "#5ec8f2" },
  { name: "Menta", value: "#5ee6b0" },
  { name: "Lime", value: "#c6f25e" },
  { name: "Ambra", value: "#ffc35e" },
  { name: "Corallo", value: "#ff8a7a" },
  { name: "Rosa", value: "#ff8fc8" },
  { name: "Lavanda", value: "#b49cff" },
  { name: "Ghiaccio", value: "#dfe8f0" },
];

/**
 * Dove sta la barra della Plancia. Se non l'hai scelto: in basso, dove le card tengono tutta la larghezza; sul
 * telefono girato, che è basso, a destra, sotto il pollice.
 */
export const navSideOf = (a: Appearance, ff: FormFactor): NavSide => a.nav ?? (ff.startsWith("phone") ? "right" : "bottom");

const KEY = "cell.appearance";

function load(): Appearance {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULT_APPEARANCE, ...(JSON.parse(raw) as Partial<Appearance>) } : DEFAULT_APPEARANCE;
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

function store(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {}
}

/** Mette l'aspetto sulla pagina. Si chiama anche al caricamento del modulo, così non c'è un lampo del tema predefinito. */
export function applyAppearance(a: Appearance) {
  const root = document.documentElement;
  root.dataset.theme = a.theme;
  root.dataset.shape = a.shape;
  root.dataset.density = a.density;
  root.dataset.motion = a.motion ? "on" : "off";
  root.style.setProperty("--accent", a.accent);
  root.style.setProperty("--icon-stroke", String(a.stroke));
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", a.theme === "notte" ? "#000000" : "#07090d");
}

applyAppearance(load());

type Ctx = { appearance: Appearance; set: (patch: Partial<Appearance>) => void; reset: () => void };
export const AppearanceContext = createContext<Ctx>({ appearance: DEFAULT_APPEARANCE, set: () => {}, reset: () => {} });
export const useAppearance = () => useContext(AppearanceContext);

/** Stato dell'aspetto per App: ogni modifica si vede subito e resta sul telefono. */
export function useAppearanceState(): Ctx {
  const [appearance, setAppearance] = useState<Appearance>(load);
  useEffect(() => {
    applyAppearance(appearance);
    store(appearance);
  }, [appearance]);
  return {
    appearance,
    set: (patch) => setAppearance((a) => ({ ...a, ...patch })),
    reset: () => setAppearance(DEFAULT_APPEARANCE),
  };
}
