// Un file di codice con i numeri di riga e i colori di VS Code (Dark+). Prima si vede il testo semplice, poi si
// colora appena Shiki e la grammatica sono pronti (caricati solo ora: vedi lib/highlight.ts).
// Struttura delle righe come la vuole .source in screens.css: <div><span.ln/><span.code/></div>.
import { useEffect, useState } from "react";
import { langOfPath, tokenize, tokenStyle, type Token } from "../lib/highlight";

export function CodeView({ path, text }: { path: string; text: string }) {
  const [tokens, setTokens] = useState<Token[][] | null>(null);
  useEffect(() => {
    setTokens(null);
    const lang = langOfPath(path);
    if (!lang) return;
    let alive = true;
    tokenize(text, lang).then((t) => alive && setTokens(t));
    return () => {
      alive = false;
    };
  }, [path, text]);

  const lines = text.split("\n");
  return (
    <pre className={`source${tokens ? " highlighted" : ""}`}>
      {lines.map((l, i) => (
        <div key={i}>
          <span className="ln">{i + 1}</span>
          <span className="code">
            {tokens?.[i]
              ? tokens[i].length
                ? tokens[i].map((t, j) => (
                    <span key={j} style={tokenStyle(t)}>
                      {t.content}
                    </span>
                  ))
                : " "
              : l || " "}
          </span>
        </div>
      ))}
    </pre>
  );
}
