// Dove gira Cell e che forma ha la finestra. Il telefono (Android, con il ponte CellNative) resta com'era; l'iPad
// apre la stessa pagina da Safari e ha bisogno di regole sue. Tutto finisce su <html> come attributi, così il CSS
// sceglie senza JavaScript:
//   data-platform  android | ipad | desktop
//   data-ff        phone-portrait | phone-landscape | medium | tablet-portrait | tablet-landscape | wide-short
//   --kb --vvh --vvtop   tastiera a schermo (iOS non accorcia la pagina: la si misura da visualViewport)
import { useSyncExternalStore } from "react";
import { onPhone } from "./bridge";

export type Platform = "android" | "ipad" | "desktop";
export type FormFactor = "phone-portrait" | "phone-landscape" | "medium" | "tablet-portrait" | "tablet-landscape" | "wide-short";

/** Safari su iPad si presenta come un Mac: lo tradisce il touch. */
export const platform: Platform = onPhone ? "android" : navigator.maxTouchPoints > 1 ? "ipad" : "desktop";
export const isTablet = platform === "ipad";

/** La forma si decide sulla finestra (Split View e Stage Manager compresi), non sul dispositivo. */
export function formFactorOf(w: number, h: number): FormFactor {
  if (w < 600) return "phone-portrait";
  if (h <= 520) return w >= 640 ? "phone-landscape" : "phone-portrait";
  if (w >= 1024 && h >= 650 && w > h) return "tablet-landscape";
  if (w >= 800 && h < 650) return "wide-short";
  if (w < 744) return "medium";
  return "tablet-portrait";
}

function current(): FormFactor {
  // sul telefono decide l'orientamento vero (con la tastiera aperta la pagina si accorcia, ma resta un telefono)
  if (platform === "android") return screen.orientation?.type.startsWith("landscape") ? "phone-landscape" : "phone-portrait";
  return formFactorOf(innerWidth, innerHeight);
}

let ff: FormFactor = current();
const subs = new Set<() => void>();

/** Tastiera a schermo: su Android la WebView si accorcia da sola (e se ne occupa main.tsx); su iOS no. */
function keyboardVars(root: HTMLElement) {
  const vv = window.visualViewport;
  const h = vv ? vv.height : innerHeight;
  const top = vv ? vv.offsetTop : 0;
  const kb = Math.max(0, Math.round(innerHeight - h - top));
  root.style.setProperty("--vvh", `${Math.round(h)}px`);
  root.style.setProperty("--vvtop", `${Math.round(top)}px`);
  root.style.setProperty("--kb", `${kb}px`);
  return kb;
}

/** Quanto copre la tastiera a schermo, in px (0 sul telefono e con la tastiera fisica). */
export let keyboardInset = 0;

function update() {
  const root = document.documentElement;
  const next = current();
  if (next !== ff) {
    ff = next;
    subs.forEach((f) => f());
  }
  root.dataset.platform = platform;
  root.dataset.ff = ff;
  if (platform !== "android") {
    keyboardInset = keyboardVars(root);
    root.classList.toggle("keyboard-open", keyboardInset > 120);
  }
}

/** Da chiamare una volta all'avvio (main.tsx). */
export function startPlatform() {
  update();
  addEventListener("resize", update);
  screen.orientation?.addEventListener("change", update);
  window.visualViewport?.addEventListener("resize", update);
  window.visualViewport?.addEventListener("scroll", update);
}

export function useFormFactor(): FormFactor {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => ff,
  );
}
