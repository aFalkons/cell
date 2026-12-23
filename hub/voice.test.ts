import { describe, expect, test } from "bun:test";
import type { Inventory, Session } from "./inventory";
import type { Deck } from "./deck";
import { aboutAgents, alternate, asksToSend, cancels, chitChat, dayOf, dictated, describe as where, endSilence, findKey, findPage, findProject, forget, findAgent, isEcho, isStop, macAction, macLine, needsAnswer, preamble, perfPage, replyNews, resolve, Sentences, shortName, watchDone, showIntent, snapshot, stateWord, TurnText, Vad, wantsClaude } from "./voice";

const session = (o: Partial<Session>): Session =>
  ({
    id: "s1",
    projectId: "p1",
    groupId: "",
    title: "Agente",
    agent: "claude",
    kind: "agent",
    display: "idle",
    indicator: null,
    needsYou: false,
    done: false,
    note: null,
    isLive: true,
    isSleeping: false,
    isPinned: false,
    isParked: false,
    tag: "",
    queued: 0,
    sendFailed: false,
    problem: null,
    lastAt: "",
    createdAt: "",
    attentionAt: "",
    workingSince: "",
    role: null,
    coordinatorId: null,
    threadState: null,
    ...o,
  }) as Session;

const inv: Inventory = {
  at: "",
  projects: [
    { id: "p1", name: "cell-agent", path: "/x" },
    { id: "p2", name: "kart", path: "/y" },
  ],
  sessions: [
    session({ id: "a", projectId: "p1", title: "Cell: errori agenti e installazione", indicator: "question", needsYou: true, note: "Quale modello preferisci?" }),
    session({ id: "b", projectId: "p2", title: "Simulatore sensori timing kart", indicator: "working" }),
    session({ id: "c", projectId: "p2", title: "Vecchia prova", isSleeping: true }),
    session({ id: "t", projectId: "p1", title: "zsh", kind: "terminal", agent: "" }),
  ],
  agents: [],
  counts: { needsYou: 1, working: 1, done: 0 },
};

const deck: Deck = {
  version: 2,
  pages: [
    {
      id: "mac",
      name: "Mac",
      items: [
        { id: "k-docker", label: "Docker", icon: { kind: "emoji", text: "🐳" }, action: { type: "app", bundleId: "com.docker.docker", name: "Docker" }, x: 0, y: 0, w: 1, h: 1 },
        { id: "k-off", label: "Spegni schermo", icon: { kind: "emoji", text: "🌙" }, action: { type: "system", what: "displaySleep" }, x: 1, y: 0, w: 1, h: 1 },
      ],
    },
    { id: "p-focus", name: "🍅 Focus", items: [] },
    { id: "p-mus", name: "🎧 Musica", items: [{ id: "w1", kind: "widget", widget: "chart", x: 0, y: 0, w: 2, h: 1 }, { id: "w2", kind: "widget", widget: "gauge", x: 2, y: 0, w: 1, h: 1 }] },
    { id: "p-dev", name: "💻 Dev", items: [{ id: "w3", kind: "widget", widget: "mac", x: 0, y: 0, w: 2, h: 1 }] },
  ],
};

describe("voce: il turno", () => {
  test("il testo è i pezzi definitivi più l'ultimo provvisorio, e solo dopo l'inizio del turno", () => {
    const t = new TurnText(5);
    expect(t.add("final", { start: 1, end: 4, text: "eco di prima" })).toBe(false);
    t.add("partial", { start: 5, end: 6, text: "fammi" });
    t.add("partial", { start: 5, end: 7, text: "fammi vedere" });
    expect(t.text).toBe("fammi vedere");
    t.add("final", { start: 5, end: 7.2, text: "Fammi vedere." });
    t.add("partial", { start: 7.3, end: 8, text: "gli agenti" });
    expect(t.text).toBe("Fammi vedere. gli agenti");
  });

  test("più pazienza se l'ultima parola lascia la frase aperta", () => {
    expect(endSilence("fammi vedere gli agenti.")).toBeLessThan(1);
    expect(endSilence("fammi vedere gli agenti e")).toBeGreaterThan(1);
    expect(endSilence("vorrei che")).toBeGreaterThan(1);
  });

  test("il rilevatore sente la voce e non il silenzio", () => {
    const vad = new Vad();
    const silence = new Int16Array(16_000);
    for (let i = 0; i < silence.length; i++) silence[i] = Math.round((Math.random() - 0.5) * 30);
    expect(vad.push(silence).voiced).toBe(0);
    const voice = new Int16Array(16_000);
    for (let i = 0; i < voice.length; i++) voice[i] = Math.round(Math.sin(i / 8) * 6000);
    expect(vad.push(voice).voiced).toBeGreaterThan(0.9);
  });
});

describe("voce: le frasi", () => {
  test("il testo che arriva a pezzi esce una frase alla volta, senza markdown", () => {
    const s = new Sentences();
    expect(s.push("Bella pen")).toEqual([]);
    expect(s.push("sata! Hai **tre** agenti")).toEqual(["Bella pensata!"]);
    expect(s.push(" al lavoro. Vuoi")).toEqual(["Hai tre agenti al lavoro."]);
    expect(s.flush()).toEqual(["Vuoi"]);
  });

  test("una frase lunghissima senza punti si spezza alla virgola", () => {
    const s = new Sentences();
    const out = s.push(`${"parola ".repeat(12)}e ancora, ${"altro ".repeat(20)}`);
    expect(out.length).toBe(1);
    expect(out[0].endsWith(",")).toBe(true);
  });
});

describe("voce: agenti e comandi", () => {
  test("lo stato detto come una persona", () => {
    expect(stateWord(inv.sessions[0])).toBe("ti ha fatto una domanda");
    expect(stateWord(inv.sessions[1])).toBe("è al lavoro");
    expect(stateWord(inv.sessions[2])).toBe("dorme");
  });

  test("la fotografia ha lo schermo, gli agenti attivi (chi ti aspetta per primo) e conta gli altri", () => {
    const s = snapshot(inv, "Plancia, sezione home");
    expect(s).toContain("[Sullo schermo: Plancia, sezione home]");
    expect(s.indexOf("Cell: errori")).toBeLessThan(s.indexOf("Simulatore"));
    expect(s).toContain("Quale modello preferisci?");
    expect(s).toContain("altri 1 fermi");
    expect(s).not.toContain("zsh");
  });

  test("le liste di agenti delle battute finite si dimenticano", () => {
    const h = forget([
      { role: "user", content: "[Sullo schermo: Plancia]\n\nchi aspetta?\n\n[Agenti attivi:\n- Cell: aspetta una tua risposta]" },
      { role: "tool", tool_call_id: "x", content: "Fatto: sullo schermo c'è la sezione agenti.\n[Agenti attivi:\n- Cell: aspetta]" },
      { role: "assistant", content: "Cell aspetta te." },
    ]);
    expect(h[0].content).toBe("[Sullo schermo: Plancia]\n\nchi aspetta?");
    expect(h[1].content).toBe("Fatto: sullo schermo c'è la sezione agenti.");
    expect(h[2].content).toBe("Cell aspetta te.");
  });

  test("la lista degli agenti solo quando se ne parla", () => {
    expect(aboutAgents("come stanno i miei agenti?")).toBe(true);
    expect(aboutAgents("chi mi sta aspettando")).toBe(true);
    expect(aboutAgents("quello del kart è fermo?")).toBe(true);
    expect(aboutAgents("Ho un'idea per un'app che ti dice cosa cucinare con quello che hai in frigo")).toBe(false);
    expect(aboutAgents("raccontami una barzelletta")).toBe(false);
  });

  test("trova l'agente dal nome o dal progetto", () => {
    expect(findAgent(inv, "quello del kart")?.id).toBe("b");
    expect(findAgent(inv, "il simulatore")?.id).toBe("b");
    expect(findAgent(inv, "Cell")?.id).toBe("a");
    expect(findAgent(inv, "a")?.id).toBe("a");
    expect(findAgent(inv, "nessuno di questi")).toBeNull();
  });

  test("la sua voce che rientra nel microfono non è un'interruzione", () => {
    expect(isEcho("hai tre agenti", "Hai tre agenti al lavoro e uno ti aspetta.")).toBe(true);
    expect(isEcho("aspetta fermati un attimo", "Hai tre agenti al lavoro.")).toBe(false);
  });

  test("«fermati» ferma e basta; «no» ferma un messaggio che sta per partire", () => {
    expect(isStop("fermati")).toBe(true);
    expect(isStop("No, fermati un attimo.")).toBe(true);
    expect(isStop("basta così grazie")).toBe(true);
    expect(isStop("ok ok va bene così")).toBe(true);
    expect(isStop("no fermati, adesso devo fare tre cose")).toBe(false);
    expect(isStop("aspetta, mandalo a Cell")).toBe(false);
    expect(isStop("fammi vedere gli agenti")).toBe(false);
    expect(cancels("no aspetta")).toBe(true);
    expect(cancels("annulla")).toBe(true);
    expect(cancels("perfetto")).toBe(false);
  });

  test("pensaci bene va a Claude", () => {
    expect(wantsClaude("come faccio il lancio? pensaci bene")).toBe(true);
    expect(wantsClaude("chiedi a Claude cosa ne pensa")).toBe(true);
    expect(wantsClaude("fammi vedere gli agenti")).toBe(false);
    expect(chitChat("Ho un'idea per un'app che ti dice cosa cucinare con quello che hai in frigo, che ne pensi?")).toBe(true);
    expect(chitChat("che ne pensi del piano per il lancio?")).toBe(false);
    expect(chitChat("ho un'idea, pensaci bene")).toBe(false);
  });

  test("fammi vedere: la pagina giusta, e l'agente se l'hai nominato", () => {
    const sec = (t: string) => {
      const r = showIntent(inv, t, deck);
      return r?.kind === "plancia" ? r.section : r?.kind === "view" ? r.view.name : null;
    };
    expect(showIntent(inv, "Ciao, fammi vedere come stanno messi i miei agenti e poi dimmi quale sta aspettando")).toEqual({ kind: "plancia", section: "agents", agent: null, page: null });
    expect(showIntent(inv, "com'è messo quello del kart?")?.agent?.id).toBe("b");
    expect(showIntent(inv, "fammi vedere il simulatore")?.agent?.id).toBe("b");
    expect(sec("Ciao, fan vedere come stanno messi i miei agenti")).toBe("agents");
    expect(sec("torna alla home")).toBe("home");
    expect(sec("cosa ho oggi? fammi vedere")).toBe("today");
    expect(sec("metti un po' di musica")).toBeNull();
    expect(sec("ho un'idea per un'app di ricette")).toBeNull();
  });

  test("tutta l'app: schermate, pagine dei tasti, prestazioni, chat", () => {
    const at = (t: string) => showIntent(inv, t, deck);
    expect(at("apri l'agenda")).toMatchObject({ kind: "view", view: { name: "agenda" } });
    expect(at("fammi vedere l'agenda di domani")).toMatchObject({ kind: "view", view: { name: "agenda", date: dayOf("domani") } });
    expect(at("apri le impostazioni")).toMatchObject({ kind: "view", view: { name: "settings" } });
    expect(at("fammi vedere come stanno messe le mie prestazioni")).toMatchObject({ kind: "plancia", section: "deck", page: { id: "p-mus" }, perf: true });
    expect(at("come sta il Mac?")).toMatchObject({ kind: "plancia", perf: true });
    expect(at("apri la pagina dev dei tasti")).toMatchObject({ kind: "plancia", section: "deck", page: { id: "p-dev" } });
    expect(at("apri la chat di Cell")).toMatchObject({ kind: "view", view: { name: "session", id: "a" } });
    expect(at("apri l'agente del kart")).toMatchObject({ kind: "view", view: { name: "session", id: "b" } });
    expect(at("fammi vedere i file di cell-agent")).toMatchObject({ kind: "view", view: { name: "files", projectId: "p1" } });
    expect(at("fammi vedere le modifiche del kart")).toMatchObject({ kind: "view", view: { name: "changes", projectId: "p2" } });
    expect(at("vai ai server accesi")).toMatchObject({ kind: "view", view: { name: "ports" } });
    expect(at("apri la musica")).toMatchObject({ kind: "plancia", section: "music" });
  });

  test("solo «Ecco.» se volevi solo andarci", () => {
    const at = (t: string) => showIntent(inv, t, deck)!;
    expect(needsAnswer("apri le impostazioni", at("apri le impostazioni"))).toBe(false);
    expect(needsAnswer("apri la chat del kart", at("apri la chat del kart"))).toBe(false);
    expect(needsAnswer("fammi vedere come stanno messi i miei agenti", at("fammi vedere come stanno messi i miei agenti"))).toBe(true);
    expect(needsAnswer("fammi vedere le prestazioni", at("fammi vedere le prestazioni"))).toBe(true);
  });

  test("i posti chiesti dal modello", () => {
    expect(resolve(inv, deck, { dove: "chat", agente: "kart" })).toMatchObject({ view: { name: "session", id: "b" } });
    expect(resolve(inv, deck, { dove: "chat", agente: "nessuno così" })).toContain("Nessun agente");
    expect(resolve(inv, deck, { dove: "file" })).toContain("progetto");
    expect(resolve(inv, deck, { dove: "file", agente: "kart" })).toMatchObject({ view: { name: "files", projectId: "p2" } });
    expect(resolve(inv, deck, { dove: "tasti", pagina: "focus" })).toMatchObject({ page: { id: "p-focus" } });
    expect(resolve(inv, deck, { dove: "diario", data: "ieri" })).toMatchObject({ view: { name: "diary", date: dayOf("ieri") } });
    expect(resolve(inv, deck, { dove: "cantina" })).toContain("Non c'è");
    expect(where(resolve(inv, deck, { dove: "agenti", agente: "cell" }) as never)).toContain("in evidenza «Cell");
    expect(findProject(inv, "cell agent")?.id).toBe("p1");
    expect(findPage(deck, "pagina dev")?.id).toBe("p-dev");
    expect(perfPage(deck)?.id).toBe("p-mus");
  });

  test("le cose da fare sul Mac: tasti per nome e comandi comuni", () => {
    expect(findKey(deck, "apri Docker")?.key.id).toBe("k-docker");
    expect(findKey(deck, "spegni schermo")?.key.id).toBe("k-off");
    expect(findKey(deck, "apri qualcosa")).toBeNull();
    expect(macAction("metti in pausa")).toEqual({ type: "media", what: "toggle" });
    expect(macAction("passa alla prossima")).toEqual({ type: "media", what: "next" });
    expect(macAction("abbassa il volume")).toEqual({ type: "volume", what: "down" });
    expect(macAction("come stai")).toBeNull();
  });

  test("l'agente a cui hai scritto: quando ha finito e cosa ha risposto", () => {
    const T = 1_797_600_000_000;
    const w = { id: "b", title: "Simulatore sensori timing kart", since: T, started: false };
    const kart = inv.sessions[1];
    expect(watchDone(w, kart, T + 5_000)).toBe(false);
    expect(w.started).toBe(true);
    expect(watchDone(w, { ...kart, indicator: "idle", done: true }, T + 10_000)).toBe(true);
    expect(watchDone({ ...w, started: false }, { ...kart, indicator: "idle" }, T + 10_000)).toBe(false);
    expect(watchDone({ ...w, started: false }, { ...kart, indicator: "idle" }, T + 31_000)).toBe(true);
    expect(watchDone({ ...w, started: false }, { ...kart, indicator: "question" }, T + 1_000)).toBe(true);
    const doc = {
      items: [
        { kind: "assistant" as const, id: "1", at: T - 100_000, text: "vecchia risposta" },
        { kind: "user" as const, id: "2", at: T, text: "scrivi un test" },
        { kind: "assistant" as const, id: "3", at: T + 4_000, text: "Ho scritto il test del timer: passa." },
      ],
      pending: null,
    };
    const n = replyNews(doc, kart, w.since)!;
    expect(n).toContain("Ho scritto il test del timer");
    expect(n).not.toContain("vecchia risposta");
    expect(n).toContain("«Simulatore sensori timing kart»");
    expect(replyNews({ items: [], pending: null }, kart, w.since)).toBeNull();
    expect(replyNews({ items: [], pending: { kind: "question", questions: [{ question: "Quale framework?", header: "", multiSelect: false, options: [] }] } }, kart, w.since)).toContain("Ti chiede: Quale framework?");
  });

  test("le aperture vuote non si dicono", () => {
    expect(preamble("Ecco, un'idea interessante!")).toBe(true);
    expect(preamble("Certo!")).toBe(true);
    expect(preamble("Che ne penso?")).toBe(true);
    expect(preamble("Ecco.")).toBe(true);
    expect(preamble("Ecco i tuoi agenti: due aspettano te.")).toBe(false);
    expect(preamble("Potresti partire dagli avanzi in frigo.")).toBe(false);
  });

  test("la panoramica degli agenti, anche da dentro un progetto", () => {
    const all = { kind: "plancia", section: "agents", agent: null, page: null };
    for (const t of ["Fammi vedere i miei agenti in generale", "la visione generale degli agenti", "fammi vedere tutti i progetti", "esci da questo progetto", "fammi vedere gli agenti in generale, non solo questo", "fammi vedere la pagina degli agenti"])
      expect(showIntent(inv, t, deck)).toEqual(all as never);
  });

  test("manda a un agente solo se lo chiedi", () => {
    expect(asksToSend("Scrivi all'agente del kart, aggiungi un test per il timer.")).toBe(true);
    expect(asksToSend("Scrivi alla gente del kart, aggiungi un test")).toBe(true);
    expect(asksToSend("manda questo prompt a Cell e vedi che ti dice")).toBe(true);
    expect(asksToSend("chiedigli se ha finito")).toBe(true);
    expect(asksToSend("chiedi a Cell se ha finito")).toBe(true);
    expect(asksToSend("che cosa sta facendo la musica?")).toBe(false);
    expect(asksToSend("che mi dici della musica?")).toBe(false);
    expect(asksToSend("fammi vedere i miei agenti")).toBe(false);
  });

  test("il messaggio per l'agente con le tue parole", () => {
    expect(dictated("Scrivi all'agente del kart, aggiungi un test per il timer.")).toBe("Aggiungi un test per il timer.");
    expect(dictated("ok adesso manda a Cell questo prompt: controlla i log dell'hub e vedi che ti dice")).toBe("Controlla i log dell'hub");
    expect(dictated("chiedi a Cell se ha finito")).toBeNull();
    expect(dictated("ho un'idea, che ne pensi?")).toBeNull();
  });

  test("date, stato del Mac e nomi corti a voce", () => {
    expect(dayOf("domani", new Date(2026, 11, 31))).toBe("2027-01-01");
    expect(dayOf("2026-12-20")).toBe("2026-12-20");
    expect(dayOf("prima o poi")).toBeUndefined();
    expect(macLine({ cpu: 12.4, mem: { used: 8e9, total: 16e9 }, battery: { percent: 80, charging: true, plugged: true }, net: null, disk: { used: 400e9, total: 500e9 }, at: 0 })).toBe(
      "CPU al 12%, memoria al 50% (8 GB su 16 GB), disco al 80% (liberi 100 GB), batteria al 80% in carica.",
    );
    expect(shortName("Cell: errori agenti e installazione")).toBe("Cell");
    expect(shortName("Simulatore sensori timing kart veloce")).toBe("Simulatore sensori timing kart");
  });
});

describe("voce: la conversazione che il modello accetta", () => {
  const u = (c: string) => ({ role: "user" as const, content: c });
  const a = (c: string) => ({ role: "assistant" as const, content: c });
  const call = { role: "assistant" as const, content: "", tool_calls: [{ id: "x1", type: "function" as const, function: { name: "mostra", arguments: "{}" } }] };
  const res = { role: "tool" as const, tool_call_id: "x1", content: "fatto" };
  const ok = (ms: { role: string; content: string; tool_calls?: unknown[] }[]) => {
    const roles = ms.filter((m) => m.role === "user" || (m.role === "assistant" && !m.tool_calls?.length)).map((m) => m.role);
    return roles.every((r, i) => r === (i % 2 === 0 ? "user" : "assistant"));
  };
  test("due domande di fila (turno interrotto): in mezzo un «Ok.»", () => {
    const out = alternate([{ role: "system", content: "s" }, u("fermati"), u("apri le impostazioni")]);
    expect(ok(out)).toBe(true);
    expect(out.map((m) => m.content)).toEqual(["s", "fermati", "Ok.", "apri le impostazioni"]);
  });
  test("domanda, strumento, domanda: va bene dopo la risposta che manca", () => {
    expect(ok(alternate([u("agenti"), call, res, u("e il Mac?")]))).toBe(true);
  });
  test("due risposte di fila diventano una, quella prima di ogni domanda sparisce", () => {
    const out = alternate([a("ciao"), u("uno"), a("A"), call, res, a("B"), u("due")]);
    expect(ok(out)).toBe(true);
    expect(out.filter((m) => m.role === "assistant" && !m.tool_calls).map((m) => m.content)).toEqual(["A B"]);
  });
  test("una conversazione già in ordine resta uguale", () => {
    const msgs = [{ role: "system" as const, content: "s" }, u("uno"), call, res, a("Ecco."), u("due"), a("Ok.")];
    expect(alternate(msgs)).toEqual(msgs);
  });
});

