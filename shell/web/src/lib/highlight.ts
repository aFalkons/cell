// Colorazione del codice come VS Code: Shiki (grammatiche TextMate di VS Code) con il tema Dark+.
// Tutto caricato al bisogno: il nucleo al primo file aperto, la grammatica di un linguaggio solo la prima volta che
// serve. Motore JavaScript (niente WASM). File troppo grandi restano in testo semplice per non bloccare il telefono.
import type { HighlighterCore, ThemedToken } from "shiki/core";

export type Token = Pick<ThemedToken, "content" | "color" | "fontStyle">;

const THEME = "dark-plus";
const MAX_CHARS = 300_000;
const MAX_LINES = 6_000;

type Loader = () => Promise<{ default: unknown }>;
const L = {
  typescript: () => import("@shikijs/langs/typescript"),
  tsx: () => import("@shikijs/langs/tsx"),
  javascript: () => import("@shikijs/langs/javascript"),
  jsx: () => import("@shikijs/langs/jsx"),
  json: () => import("@shikijs/langs/json"),
  css: () => import("@shikijs/langs/css"),
  scss: () => import("@shikijs/langs/scss"),
  html: () => import("@shikijs/langs/html"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  "objective-c": () => import("@shikijs/langs/objective-c"),
  python: () => import("@shikijs/langs/python"),
  java: () => import("@shikijs/langs/java"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  swift: () => import("@shikijs/langs/swift"),
  go: () => import("@shikijs/langs/go"),
  rust: () => import("@shikijs/langs/rust"),
  shellscript: () => import("@shikijs/langs/shellscript"),
  yaml: () => import("@shikijs/langs/yaml"),
  toml: () => import("@shikijs/langs/toml"),
  sql: () => import("@shikijs/langs/sql"),
  xml: () => import("@shikijs/langs/xml"),
  dockerfile: () => import("@shikijs/langs/dockerfile"),
  php: () => import("@shikijs/langs/php"),
  ruby: () => import("@shikijs/langs/ruby"),
  csharp: () => import("@shikijs/langs/csharp"),
  dart: () => import("@shikijs/langs/dart"),
  vue: () => import("@shikijs/langs/vue"),
  svelte: () => import("@shikijs/langs/svelte"),
  diff: () => import("@shikijs/langs/diff"),
  ini: () => import("@shikijs/langs/ini"),
  make: () => import("@shikijs/langs/make"),
  graphql: () => import("@shikijs/langs/graphql"),
  lua: () => import("@shikijs/langs/lua"),
  markdown: () => import("@shikijs/langs/markdown"),
} satisfies Record<string, Loader>;
type Lang = keyof typeof L;

const EXT: Record<string, Lang> = {
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx",
  json: "json", jsonc: "json", json5: "json", webmanifest: "json",
  css: "css", scss: "scss", sass: "scss", html: "html", htm: "html",
  c: "c", h: "cpp", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp", ino: "cpp", m: "objective-c", mm: "objective-c",
  py: "python", pyi: "python", java: "java", kt: "kotlin", kts: "kotlin", gradle: "kotlin", swift: "swift", go: "go", rs: "rust",
  sh: "shellscript", bash: "shellscript", zsh: "shellscript", command: "shellscript",
  yml: "yaml", yaml: "yaml", toml: "toml", sql: "sql", xml: "xml", svg: "xml", plist: "xml", xsd: "xml",
  php: "php", rb: "ruby", cs: "csharp", dart: "dart", vue: "vue", svelte: "svelte",
  diff: "diff", patch: "diff", ini: "ini", cfg: "ini", conf: "ini", properties: "ini", env: "ini",
  mk: "make", graphql: "graphql", gql: "graphql", lua: "lua", md: "markdown", markdown: "markdown",
};
const NAMES: Record<string, Lang> = { dockerfile: "dockerfile", makefile: "make", gnumakefile: "make", ".bashrc": "shellscript", ".zshrc": "shellscript", ".env": "ini", ".gitignore": "ini" };
/** Nomi che si usano nei blocchi ```lang della chat. */
const ALIAS: Record<string, Lang> = { ts: "typescript", js: "javascript", sh: "shellscript", bash: "shellscript", zsh: "shellscript", shell: "shellscript", console: "shellscript", py: "python", yml: "yaml", rs: "rust", kt: "kotlin", "c++": "cpp", objc: "objective-c", md: "markdown", rb: "ruby", cs: "csharp", docker: "dockerfile", makefile: "make" };

/** Il linguaggio di un file dal nome (o null: testo semplice). */
export function langOfPath(path: string): Lang | null {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  if (NAMES[name]) return NAMES[name];
  if (name.startsWith(".env")) return "ini";
  const ext = name.includes(".") ? name.split(".").pop()! : "";
  return EXT[ext] ?? null;
}

/** Il linguaggio di un blocco ```lang (o null). */
export function langOfFence(tag: string): Lang | null {
  const t = tag.toLowerCase().trim();
  return t in L ? (t as Lang) : (ALIAS[t] ?? EXT[t] ?? null);
}

let core: Promise<HighlighterCore> | null = null;
function highlighter() {
  core ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, theme] = await Promise.all([
      import("shiki/core"),
      import("@shikijs/engine-javascript"),
      import("@shikijs/themes/dark-plus"),
    ]);
    // forgiving: le poche regole che il motore JS non sa tradurre si saltano invece di fallire
    return createHighlighterCore({ themes: [theme.default], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) });
  })();
  return core;
}

/** Token per riga, oppure null se il file è troppo grande o il linguaggio non si carica. */
export async function tokenize(code: string, lang: Lang): Promise<Token[][] | null> {
  if (code.length > MAX_CHARS || code.split("\n", MAX_LINES + 1).length > MAX_LINES) return null;
  try {
    const h = await highlighter();
    if (!h.getLoadedLanguages().includes(lang)) await h.loadLanguage((await L[lang]()).default as never);
    return h.codeToTokensBase(code, { lang, theme: THEME });
  } catch {
    return null;
  }
}

/** Stile in linea di un token (colori e corsivo/grassetto del tema). */
export function tokenStyle(t: Token): { color?: string; fontStyle?: string; fontWeight?: number } {
  const s: { color?: string; fontStyle?: string; fontWeight?: number } = {};
  if (t.color) s.color = t.color;
  if (t.fontStyle && t.fontStyle & 1) s.fontStyle = "italic";
  if (t.fontStyle && t.fontStyle & 2) s.fontWeight = 600;
  return s;
}
