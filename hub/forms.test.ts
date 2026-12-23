import { expect, test } from "bun:test";
import { toDoc, toItems } from "./chat.ts";
import { answerMessage, markSent, openForm, readReply, readUser } from "./forms.ts";
import { buildInventory } from "./inventory.ts";

const ask = (text: string) => ({ role: "assistant", text });
const say = (text: string) => ({ role: "user", text });
// Il primo messaggio di Ghostex AI (13.6.0), con l'id che gli ha dato Ghostex stesso
const HELLO =
  'Getting set up.\n\nQ1: Getting started with Ghostex: where should we start? [Show me around](ghostex-answer:Q1 "recommended") [Theme Ghostex](ghostex-answer:Q1) [Settings](ghostex-answer:Q1) [Connect my phone](ghostex-answer:Q1) [Another computer](ghostex-answer:Q1) [Boosts and Autopilot](ghostex-answer:Q1)\n\nYou can also just ask me anything.';
const BLOCK = (tag: string, extra = "") => `Scegli.\n\n\`\`\`questions\n{"title": "Tema", "questions": [{"tag": "${tag}", "title": "Quale \\"tema\\"?", "choices": [{"label": "Scuro", "value": "dark", "recommended": true}, "Chiaro"]}, {"title": "Che nome?", "type": "text"}]${extra}}\n\`\`\``;

test("risposte con un tocco: stessa domanda, stesso id di Ghostex, testo senza indirizzi", () => {
  const { forms, text } = readReply(HELLO);
  expect(forms).toHaveLength(1);
  expect(forms[0]).toMatchObject({ id: "98179992d4a4277d6fdc6aa68d30fd98", title: "Getting started with Ghostex: where should we start?", inline: true });
  expect(forms[0].questions[0].choices.map((c) => [c.label, c.recommended]).slice(0, 2)).toEqual([["Show me around", true], ["Theme Ghostex", false]]);
  expect(text).toContain("where should we start? Show me around · Theme Ghostex · Settings");
  expect(text).not.toContain("ghostex-answer");
  expect(answerMessage(forms[0], [{ indices: [1] }])).toBe(
    '<ghostex-page-answers page="98179992d4a4277d6fdc6aa68d30fd98" title="Getting started with Ghostex: where should we start?">\n{\n  "Q1": "Theme Ghostex"\n}\n</ghostex-page-answers>',
  );
});

test("link su una riga loro, valore diverso, codice ed esempi ignorati", () => {
  const { forms } = readReply("- Q7: Cancello il ramo?\n  - è già unito\n  - [Sì](ghostex-answer:Q7=delete%20it) [No](ghostex-answer:Q7)");
  expect(forms[0].title).toBe("Cancello il ramo?");
  expect(forms[0].questions[0].choices.map((c) => c.value)).toEqual(["delete it", "No"]);
  expect(readReply("Scrivi `Ok? [Sì](ghostex-answer:Q1)` così.").forms).toEqual([]);
  expect(readReply("```\nOk? [Sì](ghostex-answer:Q1)\n```").forms).toEqual([]);
});

test("blocco questions: domande, scelta consigliata già accesa, risposte con nota e saltate", () => {
  const { forms, text } = readReply(BLOCK("Q2"));
  const [f] = forms;
  expect(f.questions.map((q) => [q.key, q.tag, q.text, q.picked])).toEqual([['Quale "tema"?', "Q2", false, [0]], ["Che nome?", "", true, []]]);
  expect(text).toBe('Scegli.\n\n**Tema**\n\n- Q2: Quale "tema"?\n- Che nome?');
  const body = (m: string) => JSON.parse(m.split("\n").slice(1, -1).join("\n"));
  expect(body(answerMessage(f, [{ indices: [0], other: "più blu" }, { other: "Notte" }]))).toEqual({ 'Quale "tema"?': "dark", 'Quale "tema"? (note)': "più blu", "Che nome?": "Notte" });
  expect(body(answerMessage(f, [{ other: "rosso" }, {}]))).toEqual({ 'Quale "tema"?': "Other", 'Quale "tema"? (note)': "rosso", "Che nome?": "skipped" });
  expect(() => answerMessage(f, [{ indices: [9] }, {}])).toThrow();
  expect(() => answerMessage(f, [])).toThrow();
  expect(readReply("```questions\n{rotto\n```")).toMatchObject({ forms: [], text: "```questions\n{rotto\n```" });
});

test("una domanda resta aperta finché non ha risposta, è ritirata o rifatta", () => {
  const id = readReply(BLOCK("Q2")).forms[0].id;
  expect(openForm([ask(BLOCK("Q2")), say("intanto dimmi altro")])?.id).toBe(id);
  expect(openForm([ask(BLOCK("Q2")), say(`<ghostex-page-answers page="${id}" title="Tema">\n{"x": "y"}\n</ghostex-page-answers>`)])).toBeNull();
  expect(openForm([ask(HELLO), say("Q1: Settings")])).toBeNull();
  expect(openForm([ask(HELLO), ask('```questions\n{"withdraw": ["Q1"]}\n```')])).toBeNull();
  expect(openForm([ask(HELLO), ask("Q1: Da dove? [Qui](ghostex-answer:Q1) [Lì](ghostex-answer:Q1)")])?.title).toBe("Da dove?");
  expect(openForm([ask("Q3: A? [x](ghostex-answer:Q3)\n\nQ4: B? [y](ghostex-answer:Q4)")])?.title).toBe("A?");
  const other = "Q9: Inviata da qui? [Sì](ghostex-answer:Q9)";
  markSent(readReply(other).forms[0].id);
  expect(openForm([ask(other)])).toBeNull();
});

test("nella chat: la domanda aspetta, la risposta si legge, le note di sistema no", () => {
  const block = (id: string, role: string, text: string) => ({ id, role, blocks: [{ type: "text", text }] });
  expect(toDoc({ messages: [block("a", "assistant", HELLO)] } as never).pending).toMatchObject({ kind: "form", inline: true });
  expect(toDoc({ messages: [block("a", "assistant", HELLO)], queue: [{ id: "q", text: "Q1: Settings" }] } as never).pending).toBeNull();
  const reply = '<ghostex-page-answers page="98179992d4a4277d6fdc6aa68d30fd98" title="x">\n{"Q1": "Settings", "Q2": ["a", "b"], "Q3": "skipped"}\n</ghostex-page-answers>\n\n<ghostex-system>\nnota\n</ghostex-system>';
  expect(readUser(reply)).toBe("Q1: Settings\nQ2: a, b\nQ3: saltata");
  expect(toItems([block("u", "user", reply), block("v", "user", "ciao\n\n<ghostex-system>\nnota\n</ghostex-system>"), block("w", "user", "<ghostex-system>x</ghostex-system>")] as never).map((i) => "text" in i && i.text)).toEqual(["Q1: Settings\nQ2: a, b\nQ3: saltata", "ciao"]);
});

test("i progetti che Ghostex aggiunge da sé si riconoscono", () => {
  const inv = buildInventory({ projects: [{ projectId: "P1", name: "io", path: "/Users/io", isHome: true }, { projectId: "P2", name: "app", path: "/Users/io/app" }] });
  expect(inv.projects.map((p) => p.builtIn)).toEqual([true, undefined]);
});
