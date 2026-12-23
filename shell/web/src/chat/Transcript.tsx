// Il transcript della chat: messaggi, ragionamento, strumenti (con dettaglio e diff apribili), immagini.
import { memo, useState, type ReactNode } from "react";
import type { Subagent } from "../hub";
import { useToast, useLongPress } from "../ui";
import { Markdown } from "./Markdown";
import { lastStep, since, SUB_STATE, SUBAGENT_TOOLS, subTitle, subTone } from "./subagentText";
import type { Hunk, Item, ToolItem } from "./useChat";
import "../styles/subagents.css";

const ICON: Record<string, string> = {
  Bash: "$",
  Read: "↧",
  Edit: "✎",
  MultiEdit: "✎",
  NotebookEdit: "✎",
  Write: "＋",
  Grep: "⌕",
  Glob: "⌕",
  WebFetch: "↗",
  WebSearch: "↗",
  Task: "◆",
  Agent: "◆",
  TodoWrite: "☑",
  AskUserQuestion: "?",
};

/** "mcp__chrome-devtools__evaluate_script" → "chrome-devtools · evaluate_script" */
const toolName = (n: string) => (n.startsWith("mcp__") ? n.slice(5).replace("__", " · ") : n);

/** Testo dell'utente senza i riferimenti agli allegati, più gli allegati a parte ([Image #1](/percorso)). */
const REF = /\[(Image|Video|Audio|PDF|File) #\d+\]\(([^)]+)\)/g;
function splitAttachments(text: string) {
  const files = [...text.matchAll(REF)].map((m) => ({ kind: m[1], path: m[2] }));
  const clean = text
    .replace(REF, "")
    .replace(/\[(Image|Video|Audio|PDF|File) #\d+\]/g, "") // segnaposto di Claude Code
    .trim();
  return { clean, files };
}

function UserAttachments({ files }: { files: { kind: string; path: string }[] }) {
  if (!files.length) return null;
  return (
    <div className="msg-files">
      {files.map((f) =>
        f.kind === "Image" ? (
          <img key={f.path} src={`/api/attachment?path=${encodeURIComponent(f.path)}`} alt="" loading="lazy" />
        ) : (
          <span key={f.path} className="attachment">
            <span className="attachment-kind">{f.kind}</span>
            <span className="attachment-name">{f.path.split("/").pop()}</span>
          </span>
        ),
      )}
    </div>
  );
}

const time = (t: number | null) => (t ? new Date(t).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }) : "");

function diffStats(hunks: Hunk[]) {
  let add = 0;
  let del = 0;
  for (const h of hunks)
    for (const l of h.lines) {
      if (l.startsWith("+")) add++;
      else if (l.startsWith("-")) del++;
    }
  return { add, del };
}

export function Diff({ hunks }: { hunks: Hunk[] }) {
  return (
    <div className="diff">
      {hunks.map((h, hi) => {
        let o = h.oldStart;
        let n = h.newStart;
        return (
          <div key={hi} className="hunk">
            <div className="hunk-head">
              @@ −{h.oldStart} +{h.newStart} @@ {h.heading}
            </div>
            {h.lines.map((l, li) => {
              const kind = l[0] === "+" ? "add" : l[0] === "-" ? "del" : "ctx";
              const num = kind === "add" ? n++ : kind === "del" ? o++ : (o++, n++);
              return (
                <div key={li} className={`dl ${kind}`}>
                  <span className="ln">{num}</span>
                  <span className="code">{l.slice(1) || " "}</span>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

const ToolRow = memo(function ToolRow({ t }: { t: ToolItem }) {
  const [open, setOpen] = useState(false);
  const stats = t.patch?.hunks.length ? diffStats(t.patch.hunks) : null;
  const file = t.summary.split("/").pop() || t.summary;
  const isFile = !!t.patch;
  return (
    <div className={`toolrow${t.isError ? " err" : ""}${t.done ? "" : " running"}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{ICON[t.name] ?? "•"}</span>
        <span className="tool-name">{toolName(t.name)}</span>
        <span className="tool-sum">{isFile ? file : t.summary}</span>
        {stats && (
          <span className="tool-stats">
            <b className="add">+{stats.add}</b> <b className="del">−{stats.del}</b>
          </span>
        )}
        {t.patch?.created && !stats && <span className="tool-stats">nuovo</span>}
        {!t.done && <span className="spinner" />}
      </button>
      {open && (
        <div className="tool-body">
          {t.patch?.hunks.length ? <Diff hunks={t.patch.hunks} /> : <pre className="tool-pre">{t.input}</pre>}
          {t.output && (
            <>
              <div className="tool-label">{t.isError ? "Errore" : "Risultato"}</div>
              <pre className="tool-pre">{t.output}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
});

/** Un campo dell'input di una chiamata (l'input arriva come JSON in testo, a volte tagliato). */
function field(input: string, key: string): string {
  try {
    const v = (JSON.parse(input) as Record<string, unknown>)[key];
    if (typeof v === "string") return v;
  } catch {}
  return input.match(new RegExp(`"${key}":\\s*"((?:[^"\\\\]|\\\\.)*)"`))?.[1]?.replace(/\\n/g, " ") ?? "";
}

/**
 * La chiamata con cui l'agente lancia un subagente: una card con cosa gli ha chiesto e cosa sta facendo adesso;
 * toccandola si apre la sua conversazione (se si sa quale subagente è). Senza, si apre come gli altri strumenti.
 */
const AgentCallRow = memo(function AgentCallRow({ t, sub, onOpen }: { t: ToolItem; sub?: Subagent; onOpen?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const description = field(t.input, "description") || t.summary || "Subagente";
  const type = field(t.input, "subagent_type") || sub?.type || "";
  const background = field(t.input, "run_in_background") === "true" || /"run_in_background":\s*true/.test(t.input);
  // lo stato vero viene dall'elenco dei subagenti; senza, dalla chiamata (in sottofondo "finita" vuol dire solo partita)
  const state = sub?.state ?? (t.isError ? "stopped" : t.done && !background ? "done" : "work");
  const step = sub ? (state === "work" ? lastStep(sub) || "parte…" : sub.result?.replace(/\s+/g, " ") || lastStep(sub)) : t.isError ? "errore" : "";
  const go = () => (t.agentId && onOpen ? onOpen(t.agentId) : setOpen(!open));
  return (
    <div className={`agent-call ${subTone(state)}`}>
      <button className="agent-call-head" onClick={go} aria-label={t.agentId && onOpen ? `Guarda il subagente: ${description}` : undefined}>
        <span className="agent-call-icon">◆</span>
        <span className="agent-call-body">
          <b className="agent-call-title">{sub ? subTitle(sub) : description}</b>
          <span className="agent-call-meta">
            <span className="agent-call-state">
              {state === "work" ? <span className="spinner small" /> : <i />}
              {SUB_STATE[state]}
              {sub && state === "work" && sub.startedAt ? ` da ${since(sub.startedAt)}` : ""}
            </span>
            {["subagente", type, background ? "in sottofondo" : ""].filter(Boolean).join(" · ")}
          </span>
          {step && <span className="agent-call-step">{step}</span>}
        </span>
        {t.agentId && onOpen && (
          <span className="agent-call-go" aria-hidden>
            ›
          </span>
        )}
      </button>
      {open && (
        <div className="tool-body">
          <pre className="tool-pre">{t.input}</pre>
          {t.output && (
            <>
              <div className="tool-label">{t.isError ? "Errore" : "Risultato"}</div>
              <pre className="tool-pre">{t.output}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
});

function Reasoning({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button className="reasoning" onClick={() => setOpen(!open)}>
      <span className="reasoning-head">{open ? "▾" : "▸"} Ragionamento</span>
      {open && <span className="reasoning-text">{text}</span>}
    </button>
  );
}

type MsgItem = Extract<Item, { kind: "user" | "assistant" }>;

/** Il messaggio con la pressione lunga (menu dei messaggi) quando la chat lo chiede. */
function Pressable({ item, onMenu, className, children }: { item: MsgItem; onMenu?: (i: MsgItem) => void; className: string; children: ReactNode }) {
  const press = useLongPress(
    () => onMenu?.(item),
    () => {},
  );
  return (
    <div className={className} {...(onMenu ? press : {})}>
      {children}
    </div>
  );
}

/**
 * subagents / onSubagent: le chiamate Agent diventano card dei subagenti (stato dall'elenco, Chat/Subagents.tsx)
 * e toccandole si apre il subagente.
 */
export const Transcript = memo(function Transcript({
  items,
  onMenu,
  subagents,
  onSubagent,
}: {
  items: Item[];
  onMenu?: (i: MsgItem) => void;
  subagents?: Map<string, Subagent>;
  onSubagent?: (id: string) => void;
}) {
  const toast = useToast();
  const copied = () => toast("Copiato");
  return (
    <>
      {items.map((i) => {
        switch (i.kind) {
          case "user": {
            const { clean, files } = splitAttachments(i.text);
            return (
              <Pressable key={i.id} item={i} onMenu={onMenu} className="msg user">
                <UserAttachments files={files} />
                {clean && <div className="bubble user">{clean}</div>}
                <div className="msg-meta">
                  {i.fromAgent ? `da ${i.fromAgent} · ` : ""}
                  {time(i.at)}
                </div>
              </Pressable>
            );
          }
          case "assistant":
            return (
              <Pressable key={i.id} item={i} onMenu={onMenu} className="msg assistant">
                <Markdown text={i.text} onCopied={copied} />
              </Pressable>
            );
          case "reasoning":
            return <Reasoning key={i.id} text={i.text} />;
          case "tool":
            if (SUBAGENT_TOOLS.has(i.name)) return <AgentCallRow key={i.id} t={i} sub={i.agentId ? subagents?.get(i.agentId) : undefined} onOpen={onSubagent} />;
            // il subagente in sottofondo consegna così il suo resoconto: si legge come una risposta
            if (i.name === "SubagentHandback" && field(i.input, "message"))
              return (
                <div key={i.id} className="msg assistant handback">
                  <div className="tool-label">Resoconto consegnato</div>
                  <Markdown text={field(i.input, "message")} onCopied={copied} />
                </div>
              );
            return <ToolRow key={i.id} t={i} />;
          case "image":
            return (
              <div key={i.id} className="tool-label">
                🖼 {i.alt || i.path.split("/").pop()}
              </div>
            );
        }
      })}
    </>
  );
});
