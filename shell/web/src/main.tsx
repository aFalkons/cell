// Per primo: Temporal (agenda, Oggi, Plancia) c'è nel Chrome del telefono ma non nel WebKit di iPadOS 18,
// dove la Plancia restava bianca. Il polyfill si installa solo se manca, altrimenti resta quello nativo.
import "temporal-polyfill/global";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { cell } from "./bridge";
import { platform, startPlatform } from "./platform";
import { Crash } from "./Crash";
import { startSelfUpdate } from "./selfUpdate";
// Stili divisi per area (e per chi li cura): l'ordine conta, le regole dopo vincono a parità di selettore
import "./styles/base.css";
import "./styles/home.css";
import "./styles/screens.css";
import "./styles/terminal.css";
import "./styles/chat.css";
// per ultimo: le regole solo per l'iPad e le finestre grandi (data-platform, data-ff su <html>)
import "./styles/tablet.css";

// Aree sicure come variabili CSS. In alto serve (foro della fotocamera, la nostra barra di stato).
// In basso no: la shell tiene sempre nascosta la barra di navigazione ◀ ● ■ (MainActivity.hideSystemBars),
// quando la si richiama con uno swipe compare sopra la pagina senza spostarla, e con la tastiera aperta
// sta sotto la tastiera. Lasciarle spazio faceva solo un buco vuoto sotto composer e pulsanti.
const applyInsets = () => {
  const root = document.documentElement;
  if (platform !== "android") {
    // iPad e browser: le aree sicure le dà Safari (barretta Home nell'app a tutto schermo); la tastiera la misura
    // platform.ts da visualViewport, perché iOS non accorcia la pagina e screen.height non gira col dispositivo
    root.style.setProperty("--safe-top", "env(safe-area-inset-top, 0px)");
    root.style.setProperty("--safe-bottom", "env(safe-area-inset-bottom, 0px)");
    return;
  }
  const i = cell.insets();
  const keyboard = window.innerHeight < screen.height * 0.8; // la pagina si accorcia quando sale la tastiera
  root.style.setProperty("--safe-top", `${i.top}px`);
  root.style.setProperty("--safe-bottom", "0px");
  root.classList.toggle("keyboard-open", keyboard);
};
startPlatform();
startSelfUpdate();
applyInsets();
window.addEventListener("resize", applyInsets);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Crash where="Cell">
      <App />
    </Crash>
  </StrictMode>,
);
