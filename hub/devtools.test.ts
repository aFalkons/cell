import { expect, test } from "bun:test";
import { feeds, isPrivate, parseDockerPs, parseFeed } from "./devtools.ts";
import { addNote, setValue, store } from "./push.ts";

// la casella dei test va in una cartella temporanea, mai in ~/.config/cell-agent
store.file = `${process.env.TMPDIR ?? "/tmp"}/cell-push-test-${process.pid}.json`;

test("docker ps in JSON: container, progetto compose, righe rotte saltate", () => {
  const out = `{"ID":"abc123def456","Names":"db","Image":"postgres:16","State":"running","Status":"Up 2 hours","Labels":"com.docker.compose.project=asstel,foo=bar"}
non json
{"ID":"0123456789ab","Names":"web","Image":"node","State":"exited","Status":"Exited (0)","Labels":""}`;
  expect(parseDockerPs(out)).toEqual([
    { id: "abc123def456", name: "db", image: "postgres:16", state: "running", status: "Up 2 hours", project: "asstel" },
    { id: "0123456789ab", name: "web", image: "node", state: "exited", status: "Exited (0)", project: null },
  ]);
});

test("feed RSS e Atom: titolo, link, data, entità e CDATA", () => {
  const rss = `<rss><channel><title>Blog</title><item><title><![CDATA[Ciao & benvenuti]]></title><link>https://a.it/1</link><pubDate>Thu, 26 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
  expect(parseFeed(rss, "Blog")).toEqual([{ title: "Ciao & benvenuti", link: "https://a.it/1", at: Date.parse("2026-11-26T10:00:00Z"), source: "Blog" }]);
  const atom = `<feed><entry><title>Rilascio 2.0 &amp; note</title><link href="https://b.it/x"/><updated>2026-11-25T08:00:00Z</updated></entry></feed>`;
  expect(parseFeed(atom, "B")[0]).toMatchObject({ title: "Rilascio 2.0 & note", link: "https://b.it/x" });
});

test("webhook: notifiche e valori validati", () => {
  expect(addNote({ text: "Build finita", level: "boh" })).toMatchObject({ text: "Build finita", level: "info" });
  expect(() => addNote({ text: "  " })).toThrow();
  expect(setValue("build", { value: "3,2 s", color: "#4ade80", sub: "ultima" })).toMatchObject({ value: "3,2 s", color: "#4ade80", sub: "ultima" });
  expect(setValue("x", { value: 1, color: "rosso" })).not.toHaveProperty("color");
  expect(() => setValue("con spazi", { value: 1 })).toThrow();
});

test("feeds: un feed rotto dice cosa non va, gli altri arrivano lo stesso", async () => {
  const srv = Bun.serve({
    port: 0,
    fetch: (r) => {
      const p = new URL(r.url).pathname;
      if (p === "/ok") return new Response("<rss><channel><title>Buono</title><item><title>Ciao</title><link>https://x.it/1</link></item></channel></rss>");
      return p === "/html" ? new Response("<html>niente</html>") : new Response("no", { status: 404 });
    },
  });
  const at = `http://localhost:${srv.port}`;
  const all = await feeds([`${at}/ok`, `${at}/html`, `${at}/manca`], () => false);
  srv.stop(true);
  expect(all.filter((x) => !x.error).map((x) => x.title)).toEqual(["Ciao"]);
  expect(all.flatMap((x) => x.error ?? []).sort()).toEqual(["non è un feed RSS o Atom", "risponde 404"]);
});

test("feeds: solo indirizzi pubblici, anche dopo un rimando", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.1", "169.254.169.254", "100.80.1.1", "0.0.0.0", "::1", "fd7a:115c:a1e0::1", "fe80::1", "::ffff:127.0.0.1"])
    expect([ip, isPrivate(ip)]).toEqual([ip, true]);
  for (const ip of ["1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700::1111"]) expect([ip, isPrivate(ip)]).toEqual([ip, false]);
  let asked = 0;
  const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (asked++, new Response("<rss></rss>")) });
  const all = await feeds([`http://127.0.0.1:${srv.port}/a`, `http://localhost:${srv.port}/b`]);
  expect(all.map((x) => x.error)).toEqual(["non è su Internet", "non è su Internet"]);
  expect(asked).toBe(0);
  srv.stop(true);
});

test("un feed rotto apposta non blocca l'hub", () => {
  const t = performance.now();
  for (const bomb of ["<item ".repeat(300_000), "<item>" + "<title".repeat(300_000), "<item>" + "<![CDATA[".repeat(200_000) + "</item>", "<item>" + "<link ".repeat(300_000) + "</item>"]) parseFeed(`<rss>${bomb}`, "x");
  expect(performance.now() - t).toBeLessThan(1500);
});
