// Markdown delle risposte: marked (GFM) → DOMPurify → HTML. I link si aprono fuori, i blocchi di codice
// si copiano con un tocco.
// Il testo non è nostro (agenti, README, risultati degli strumenti) e sta accanto ai pulsanti che approvano i permessi:
// qui passa solo la formattazione. Niente moduli né pulsanti, niente stili che lo stendano sopra la pagina, niente
// immagini dalla rete, che partirebbero da sole portando fuori quello che c'è scritto nel loro indirizzo.
import DOMPurify from "dompurify";
import { marked } from "marked";
import { memo, useEffect, useMemo, useRef } from "react";
import { langOfFence, tokenize, tokenStyle } from "../lib/highlight";
import { copyText } from "./copy";

/** I blocchi ```lang si colorano dopo il disegno, con gli stessi colori di VS Code (lib/highlight.ts). */
async function highlightBlocks(root: HTMLElement) {
  for (const code of root.querySelectorAll<HTMLElement>("pre > code[class*='language-']")) {
    if (code.dataset.hl) continue;
    const lang = langOfFence(/language-([\w+#-]+)/.exec(code.className)?.[1] ?? "");
    if (!lang) continue;
    const src = code.textContent ?? "";
    const lines = await tokenize(src.replace(/\n$/, ""), lang);
    if (!lines || !code.isConnected) continue;
    // nodi creati a mano (textContent): nessun HTML dal testo del messaggio
    const frag = document.createDocumentFragment();
    lines.forEach((line, i) => {
      for (const t of line) {
        const span = document.createElement("span");
        span.textContent = t.content;
        Object.assign(span.style, tokenStyle(t));
        frag.appendChild(span);
      }
      if (i < lines.length - 1) frag.appendChild(document.createTextNode("\n"));
    });
    code.replaceChildren(frag);
    code.dataset.hl = lang;
  }
}

marked.setOptions({ gfm: true, breaks: false });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const INLINE_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,/i;
marked.use({
  renderer: {
    checkbox: ({ checked }) => `<span class="md-check">${checked ? "☑" : "☐"}</span> `,
    image: ({ href, text }) => (INLINE_IMAGE.test(href) ? `<img src="${esc(href)}" alt="${esc(text)}">` : `<a href="${esc(href)}">${esc(text || "immagine")} ↗</a>`),
  },
});

const purify = DOMPurify();
purify.addHook("afterSanitizeAttributes", (el) => {
  if (el.tagName === "IMG" && !INLINE_IMAGE.test(el.getAttribute("src") ?? "")) el.remove();
  // le classi dell'interfaccia no: solo il linguaggio dei blocchi di codice e la casella qui sopra
  const own = [...el.classList].filter((c) => /^language-[\w+#-]+$/.test(c) || c === "md-check").join(" ");
  if (own) el.className = own;
  else el.removeAttribute("class");
});
/** Il testo di altri, ridotto a formattazione, link e immagini già dentro il testo. */
export const cleanHtml = (markdown: string) =>
  purify.sanitize(marked.parse(markdown, { async: false }) as string, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "option", "fieldset", "dialog", "label", "video", "audio", "source", "track", "picture", "map", "area"],
    FORBID_ATTR: ["style", "id", "name", "srcset", "background", "tabindex", "popover", "popovertarget", "contenteditable", "draggable"],
    ALLOW_DATA_ATTR: false,
  });

export const Markdown = memo(function Markdown({ text, onCopied }: { text: string; onCopied?: () => void }) {
  const html = useMemo(() => cleanHtml(text), [text]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && html.includes("language-")) highlightBlocks(ref.current);
  }, [html]);
  return (
    <div
      ref={ref}
      className="md"
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const el = e.target as HTMLElement;
        const a = el.closest("a");
        if (a) {
          e.preventDefault();
          window.open(a.href, "_blank", "noopener,noreferrer"); // la shell nativa lo passa al browser
          return;
        }
        const pre = el.closest("pre");
        if (pre && copyText(pre.innerText)) onCopied?.();
      }}
    />
  );
});
