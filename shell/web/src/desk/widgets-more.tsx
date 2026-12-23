// Widget aggiunti dopo il catalogo (ondate 4–6). Registro a parte da widgets.tsx, così chi sistema i widget esistenti
// e chi ne aggiunge di nuovi non toccano lo stesso file.
import type { WidgetDef } from "./widgets";
import { CryptoWidget, DiceWidget, DockerWidget, StickerWidget, FeedsWidget, GitHubWidget, HackerNewsWidget, MonthWidget, NextUpWidget, NotesWidget, RatesWidget, ValueWidget } from "./w/more";
import "../styles/desk-more.css";

export const MORE_WIDGETS: WidgetDef[] = [
  // ---- webhook (hub/push.ts): script, CI, hook di Claude Code
  { group: "Automazione", type: "value", name: "Valore", icon: "zap", desc: "Un numero o una scritta mandati da uno script: curl -d 42 …/api/push/chiave", sizes: [[1, 1], [2, 1], [2, 2]], options: [{ key: "key", label: "Chiave", type: "text", placeholder: "visite", hint: "Lo script fa: curl -d 42 http://<Mac>:8787/api/push/visite" }, { key: "label", label: "Nome", type: "text" }, { key: "unit", label: "Unità", type: "text", placeholder: "€, ms, %" }], render: (p) => <ValueWidget {...p} /> },
  { group: "Automazione", type: "notes", name: "Notifiche", icon: "open", desc: "Gli avvisi dei tuoi script e della CI: un tocco li apre, ✕ li toglie", sizes: [[2, 2], [3, 2], [2, 3], [3, 3]], render: (p) => <NotesWidget {...p} /> },
  // ---- sviluppo
  { group: "Sviluppo", type: "github", name: "GitHub", icon: "branch", desc: "PR da rivedere e le tue, con CI e review; un tocco le apre sul Mac", sizes: [[2, 2], [3, 2], [3, 3], [4, 3]], render: () => <GitHubWidget /> },
  { group: "Sviluppo", type: "docker", name: "Docker", icon: "layers", desc: "I container per progetto: accendi e spegni", sizes: [[2, 2], [3, 2], [2, 3], [3, 3]], options: [{ key: "project", label: "Solo il progetto (compose) o il nome", type: "text", placeholder: "vuoto = tutti" }], render: (p) => <DockerWidget {...p} /> },
  // ---- notizie e mercati
  { group: "Notizie", type: "hn", name: "Hacker News", icon: "globe", desc: "Le venti storie in cima; un tocco le apre sul Mac", sizes: [[2, 2], [3, 2], [3, 3]], render: (p) => <HackerNewsWidget {...p} /> },
  { group: "Notizie", type: "feeds", name: "Notizie", icon: "globe", desc: "I tuoi feed RSS o Atom; un tocco apre l'articolo sul Mac", sizes: [[2, 2], [3, 2], [3, 3]], options: [{ key: "title", label: "Titolo", type: "text", placeholder: "Notizie" }, { key: "urls", label: "Indirizzi dei feed (uno per riga)", type: "textarea" }], render: (p) => <FeedsWidget {...p} /> },
  { group: "Notizie", type: "rates", name: "Cambi", icon: "refresh", desc: "Tassi di cambio della BCE", sizes: [[2, 1], [3, 1], [2, 2]], options: [{ key: "base", label: "Valuta di partenza", type: "text", placeholder: "EUR" }, { key: "to", label: "Verso (separate da virgola)", type: "text", placeholder: "USD, GBP, CHF" }], defaults: { base: "EUR", to: "USD, GBP, CHF, JPY" }, render: (p) => <RatesWidget {...p} /> },
  { group: "Notizie", type: "crypto", name: "Cripto", icon: "zap", desc: "Prezzi in euro e variazione di 24 ore", sizes: [[2, 1], [3, 1], [2, 2]], options: [{ key: "coins", label: "Monete (id CoinGecko)", type: "text", placeholder: "bitcoin, ethereum", hint: "Vanno bene anche i simboli più comuni: btc, eth, sol" }], defaults: { coins: "bitcoin, ethereum, solana" }, render: (p) => <CryptoWidget {...p} /> },
  // ---- agenda
  { group: "Agenda", type: "nextup", name: "Prossimo impegno", icon: "calendar", desc: "Il prossimo evento o call e quanto manca; un tocco lo apre", sizes: [[2, 1], [3, 1], [2, 2]], render: (p) => <NextUpWidget {...p} /> },
  // ---- per divertirsi
  { group: "Svago", type: "sticker", name: "Adesivo", icon: "spark", desc: "Un'emoji grande con una scritta; un tocco la fa saltare", sizes: [[1, 1], [2, 1], [2, 2]], options: [{ key: "emoji", label: "Emoji", type: "text", placeholder: "🚀" }, { key: "text", label: "Scritta", type: "text", placeholder: "Si parte!" }], defaults: { emoji: "🚀", text: "Si parte!" }, render: (p) => <StickerWidget {...p} /> },
  { group: "Svago", type: "dice", name: "Dado", icon: "grid", desc: "Dado, testa o croce, o scegli tu da una lista", sizes: [[1, 1], [2, 1], [2, 2]], options: [{ key: "mode", label: "Cosa", type: "select", choices: [["dice", "Dado"], ["coin", "Testa o croce"], ["list", "Scegli da una lista"]] }, { key: "title", label: "Titolo (lista)", type: "text", placeholder: "Cosa mangio?" }, { key: "choices", label: "Scelte (una per riga)", type: "textarea" }], defaults: { mode: "dice" }, render: (p) => <DiceWidget {...p} /> },
  { group: "Agenda", type: "month", name: "Mese", icon: "calendar", desc: "Il calendario: tocca un giorno e vedi cosa c'è", sizes: [[2, 2], [2, 3], [3, 3]], render: (p) => <MonthWidget {...p} /> },
];
