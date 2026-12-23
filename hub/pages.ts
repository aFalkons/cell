/**
 * Le pagine che l'hub serve, con le intestazioni di sicurezza: l'interfaccia compilata (shell/web/dist) e la pagina
 * per collegare un dispositivo nuovo, l'unica che si vede senza credenziale.
 *
 * La CSP conta perché l'interfaccia mostra testo scritto da altri (risposte degli agenti, file, feed): anche se
 * qualcosa sfuggisse a DOMPurify non potrebbe eseguire script, né mandare dati a un sito suo con un'immagine.
 */

import { createHash } from "node:crypto";

/** I servizi pubblici che i widget leggono dal dispositivo (meteo, aria, Hacker News, cambi, monete). */
const PUBLIC_APIS = [
  "https://api.open-meteo.com",
  "https://geocoding-api.open-meteo.com",
  "https://air-quality-api.open-meteo.com",
  "https://hacker-news.firebaseio.com",
  "https://api.frankfurter.dev",
  "https://api.coingecko.com",
];

/** Gli script scritti dentro la pagina, come li vuole la CSP: si ammettono uno per uno, per impronta. */
export const inlineHashes = (html: string) =>
  [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`);

/** @param framed la pagina può contenere le anteprime dei siti. Nell'app Android no: il ponte nativo entra in ogni iframe. */
export function csp(html: string, host: string, framed = true): string {
  const name = /^[\w.-]+$/.test(host.replace(/:\d+$/, "")) ? host.replace(/:\d+$/, "") : "localhost";
  return [
    "default-src 'self'",
    `script-src 'self' ${inlineHashes(html).join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    // ws/wss espliciti: non tutti i browser li comprendono in 'self'
    `connect-src 'self' ws://${name}:* wss://${name}:* ${PUBLIC_APIS.join(" ")}`,
    // le anteprime dei siti: stesso Mac, altre porte (hub/project.ts)
    framed ? `frame-src http://${name}:* https://${name}:*` : "frame-src 'none'",
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'", // Cell manda tutto da codice: un modulo nella pagina non è suo
  ].join("; ");
}

/** Le intestazioni di ogni risposta dell'hub. Chi ha già scelto la sua (i file grezzi) la tiene. */
export function harden(res: Response): Response {
  const h = res.headers;
  const add = (k: string, v: string) => h.has(k) || h.set(k, v);
  add("x-content-type-options", "nosniff");
  add("referrer-policy", "no-referrer");
  add("cross-origin-resource-policy", "same-origin");
  // un file aperto da solo (SVG, HTML) non esegue niente; i PDF no, il loro lettore non parte in un documento isolato
  const pdf = h.get("content-type")?.startsWith("application/pdf");
  add("content-security-policy", pdf ? "frame-ancestors 'self'" : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; sandbox");
  return res;
}

export function page(html: string, req: Request, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
      // "; wv)": la WebView di Android
      "content-security-policy": csp(html, req.headers.get("host") ?? "", !req.headers.get("user-agent")?.includes("; wv)")),
      "permissions-policy": "microphone=(self), camera=(), geolocation=(), payment=(), usb=()",
    },
  });
}

/** La pagina di collegamento. `#pair=CODICE` nell'indirizzo lo riempie da solo (il QR): dopo il # non va al server. */
export const PAIR_HTML = `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Cell">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<title>Cell · collega</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; margin: 0; }
  body { min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: #07090d; color: #eef1f6;
         font: 16px/1.45 -apple-system, system-ui, Roboto, sans-serif; -webkit-text-size-adjust: 100%; }
  main { width: 100%; max-width: 380px; }
  h1 { font-size: 26px; line-height: 1.15; letter-spacing: -.02em; font-weight: 650; text-wrap: balance; }
  p { margin-top: 10px; color: #9aa4b5; }
  code { font: 13.5px ui-monospace, Menlo, monospace; color: #d6dce7; background: #141922; padding: 3px 7px; border-radius: 7px; white-space: nowrap; }
  form { margin-top: 28px; display: grid; gap: 16px; }
  label { display: grid; gap: 7px; font-size: 14px; color: #9aa4b5; }
  input { width: 100%; height: 54px; padding: 0 16px; border: 1px solid #262e3b; border-radius: 14px; background: #0e1219; color: inherit; font: inherit; }
  input:focus-visible { outline: 2px solid #7aa2ff; outline-offset: 1px; }
  #code { height: 66px; text-align: center; text-transform: uppercase; letter-spacing: .16em; font: 600 25px ui-monospace, Menlo, monospace; }
  button { height: 54px; border: 0; border-radius: 14px; background: #eef1f6; color: #07090d; font: 600 16px/1 inherit; font-family: inherit; }
  button:disabled { opacity: .45; }
  #msg { min-height: 24px; margin: 0; color: #ff9b8f; }
</style>
</head>
<body>
<main>
  <h1>Collega questo dispositivo</h1>
  <p>Sul Mac, nel terminale, scrivi <code>cell pair</code> e copia qui il codice. Vale cinque minuti.</p>
  <form>
    <label>Codice<input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="9" placeholder="ABCD-2345" required></label>
    <label>Nome del dispositivo<input id="name" name="name" autocomplete="off" maxlength="40" required></label>
    <button>Collega</button>
    <p id="msg" role="alert"></p>
  </form>
</main>
<script>
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var ua = navigator.userAgent, form = document.forms[0], button = form.querySelector("button");
  $("name").value = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad"
    : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Browser del Mac" : "Browser";
  function enter() {
    // il codice non resta nell'indirizzo, il resto (#/s/…) sì
    location.replace(location.pathname + (/^#pair=/.test(location.hash) ? "" : location.hash));
    if (location.hash && !/^#pair=/.test(location.hash)) location.reload();
  }
  function send() {
    button.disabled = true; $("msg").textContent = "";
    fetch("/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: $("code").value, name: $("name").value }) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error); enter(); }); })
      .catch(function (e) { $("msg").textContent = e.message || "Il Mac non risponde."; button.disabled = false; $("code").select(); });
  }
  form.addEventListener("submit", function (e) { e.preventDefault(); send(); });
  // nell'app Android si collega l'app intera, notifiche comprese, dalla sua pagina
  if (window.CellNative && CellNative.setup) CellNative.setup();
  // aperta da un link di un altro sito il cookie non parte e si arriva qui anche se già collegati: si ricontrolla da dentro
  fetch("/api/devices/me").then(function (r) {
    if (r.ok) return enter();
    var m = location.hash.match(/^#pair=([\\w-]+)/);
    if (m) { $("code").value = m[1]; send(); } else $("code").focus();
  });
})();
</script>
</body>
</html>
`;
