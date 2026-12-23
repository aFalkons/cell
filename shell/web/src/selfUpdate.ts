// La pagina si aggiorna da sola quando sul Mac c'è un dist nuovo. Sul telefono gli aggiornamenti li ricarica chi
// fa il deploy; sull'iPad no, e una correzione restava ferma finché non si ricaricava a mano.
// Si confrontano i nomi di script e stili (index-<hash>.js e .css: se cambia solo la grafica cambia solo il secondo)
// con quelli dell'index.html servito adesso. Si ricarica solo
// in momenti innocui: tornando sull'app, oppure dopo 2 minuti senza tocchi; mai con testo non inviato nei campi,
// mentre si registra o con modifiche non salvate (holdUpdates).

const IDLE_MS = 120_000;
const EVERY_MS = 5 * 60_000;

const buildOf = (html: string) => {
  const js = html.match(/src="[^"]*?(index-[\w-]+\.js)"/)?.[1];
  return js ? `${js} ${html.match(/href="[^"]*?(index-[\w-]+\.css)"/)?.[1] ?? ""}` : null;
};
// letto all'avvio: dopo, la pagina può aggiungere altri stili
const mine = buildOf(document.documentElement.outerHTML);

let lastTouch = Date.now();
/** Chi sta facendo qualcosa che un ricaricamento perderebbe: un contatore per motivo, così i blocchi non si pestano. */
const holds = new Map<string, number>();

/**
 * Chi registra o ha modifiche non salvate chiede di non essere interrotto: holdUpdates(true, motivo) e poi
 * holdUpdates(false, motivo). Ogni true va chiuso dal suo false; motivi diversi restano indipendenti.
 */
export function holdUpdates(on: boolean, key = "altro") {
  const n = Math.max(0, (holds.get(key) ?? 0) + (on ? 1 : -1));
  if (n) holds.set(key, n);
  else holds.delete(key);
}
const busy = () => holds.size > 0;

const UNSENT = [".composer textarea", ".sheet textarea", ".sheet input", ".ke-panel textarea", ".ke-panel input", "[data-update-hold]"].join(", ");

function typing() {
  const a = document.activeElement as HTMLElement | null;
  if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable)) return true;
  // testo scritto e non ancora inviato, anche col cursore altrove: la bozza del composer (vive solo nello stato),
  // i campi di un foglio o dell'editor dei tasti aperti, e chi lo chiede con data-update-hold. Non le ricerche né
  // i campi sempre pieni (impostazioni, diario che si salva da sé): bloccherebbero gli aggiornamenti per sempre.
  return [...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(UNSENT)].some((el) => el.type !== "search" && el.value.trim() !== "");
}

async function check(reason: "back" | "idle") {
  if (!mine || busy() || typing()) return; // in sviluppo (Vite) non c'è un index-<hash>.js: niente da fare
  if (reason === "idle" && Date.now() - lastTouch < IDLE_MS) return;
  try {
    const r = await fetch(location.href, { cache: "no-store" });
    if (!r.ok) return;
    const served = buildOf(await r.text());
    if (served && served !== mine && !typing() && !busy()) location.reload();
  } catch {
    /* Mac non raggiungibile: si riprova al giro dopo */
  }
}

export function startSelfUpdate() {
  addEventListener("pointerdown", () => (lastTouch = Date.now()), { capture: true, passive: true });
  addEventListener("keydown", () => (lastTouch = Date.now()), { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void check("back"));
  addEventListener("pageshow", (e) => (e as PageTransitionEvent).persisted && void check("back"));
  setInterval(() => document.visibilityState === "visible" && void check("idle"), EVERY_MS);
}
