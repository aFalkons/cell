import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Access, CODE_MS, fromHere, isTailscale, setCookie } from "./access.ts";
import { csp, harden, inlineHashes, PAIR_HTML } from "./pages.ts";

const IPAD = "100.80.1.2";
const ALTRO = "100.80.1.3";
const MAC = "127.0.0.1";
let dir: string;
let t = 1_000_000;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cell-access-"));
  t = 1_000_000;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const open = (o: { lan?: boolean } = {}) => new Access({ dir, now: () => t, ...o });
const ask = (a: Access, ip: string, headers: Record<string, string> = {}, path = "/api/inventory", method = "GET", preview = false) => {
  const url = new URL(`http://100.80.1.1:8787${path}`);
  return a.check(new Request(url, { method, headers: { host: url.host, ...headers } }), url, ip, preview);
};
const paired = (a: Access, ip = IPAD, name = "iPad") => a.pair(a.newCode().code, name, ip);

test("senza credenziale non entra nessuno, nemmeno dal Mac", () => {
  const a = open();
  for (const ip of [MAC, "::1", "::ffff:127.0.0.1", IPAD]) expect(ask(a, ip)).toMatchObject({ ok: false, status: 401 });
  expect(ask(a, IPAD, { cookie: "cell=inventato" })).toMatchObject({ ok: false, status: 401, why: "credenziale non valida" });
});

test("la rete locale è chiusa, anche con la credenziale giusta; HUB_LAN la apre", () => {
  const a = open();
  const { token } = paired(a);
  for (const ip of ["192.168.1.20", "10.0.0.4", "172.20.10.2", "100.63.0.1", "100.128.0.1", undefined]) expect(isTailscale(ip)).toBe(false);
  expect(ask(a, "192.168.1.20", { cookie: `cell=${token}` })).toMatchObject({ ok: false, status: 403 });
  const b = open({ lan: true });
  expect(ask(b, "192.168.1.20")).toMatchObject({ ok: false, status: 401 }); // aperta, ma la credenziale serve sempre
  const lan = b.pair(b.newCode().code, "Telefono", "192.168.1.20");
  expect(ask(b, "192.168.1.31", { cookie: `cell=${lan.token}` }).ok).toBe(true); // il DHCP cambia indirizzo
});

test("codice: vale una volta, cinque minuti, e muore dopo cinque errori", () => {
  const a = open();
  const { code } = a.newCode();
  expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
  const { token, device } = a.pair(`${code.slice(0, 4).toLowerCase()} - ${code.slice(4)}`, "  iPad\u0000  di  casa ", IPAD);
  expect(device).toMatchObject({ name: "iPad di casa", ip: IPAD });
  expect(ask(a, IPAD, { cookie: `cell=${token}` })).toMatchObject({ ok: true, who: device.id });
  expect(() => a.pair(code, "Altro", IPAD)).toThrow("scaduto");

  t += 60_001;
  const late = a.newCode().code;
  t += CODE_MS + 1;
  expect(() => a.pair(late, "Altro", IPAD)).toThrow("scaduto");

  const good = a.newCode().code;
  for (let i = 0; i < 5; i++) expect(() => a.pair("AAAAAAAA", "Altro", ALTRO)).toThrow("sbagliato");
  expect(() => a.pair(good, "Altro", ALTRO)).toThrow("scaduto");
  // al più dieci tentativi al minuto, anche facendo codici nuovi
  for (let i = 0; i < 3; i++) expect(() => a.pair("AAAAAAAA", "Altro", ALTRO)).toThrow();
  expect(() => a.pair(a.newCode().code, "Altro", ALTRO)).toThrow("Troppi tentativi");
  expect(a.list()).toHaveLength(1);
});

test("una credenziale nata da Tailscale vale solo da quel dispositivo", () => {
  const a = open();
  const { token } = paired(a);
  expect(ask(a, ALTRO, { cookie: `cell=${token}` })).toMatchObject({ ok: false, status: 401, why: "indirizzo diverso" });
  expect(ask(a, `::ffff:${IPAD}`, { authorization: `Bearer ${token}` }).ok).toBe(true);
  expect(ask(a, MAC, { authorization: `Bearer ${token}` }).ok).toBe(true); // lo stesso telefono, col cavo
});

test("un altro sito non può dare comandi, nemmeno dal browser del Mac", () => {
  const a = open();
  const { token } = paired(a, MAC, "Browser");
  const cookie = `cell=${token}`;
  const post = (h: Record<string, string>) => ask(a, MAC, { cookie, ...h }, "/api/agents", "POST");
  expect(post({ origin: "http://100.80.1.1:8787", "sec-fetch-site": "same-origin" }).ok).toBe(true);
  for (const origin of ["https://evil.example", "null", "http://100.80.1.1:49152", "http://100.80.1.1.evil.example:8787"])
    expect(post({ origin })).toMatchObject({ ok: false, status: 403 });
  // un'immagine o uno script dal sito in anteprima: niente Origin, ma il browser dice da dove viene
  expect(ask(a, MAC, { cookie, "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" })).toMatchObject({ status: 403 });
  expect(ask(a, MAC, { cookie, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" })).toMatchObject({ status: 403 });
  // aprire Cell da un link sì, e così pure l'iframe di un'anteprima
  expect(ask(a, MAC, { cookie, "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate" }, "/").ok).toBe(true);
  expect(ask(a, MAC, { cookie, "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate" }, "/api/x", "GET", true).ok).toBe(true);
});

test("un modulo o un'immagine infilati nella pagina non danno comandi, anche se partono dalla nostra origine", () => {
  const a = open();
  const { token } = paired(a, MAC, "Browser");
  const from = { cookie: `cell=${token}`, origin: "http://100.80.1.1:8787", "sec-fetch-site": "same-origin" };
  const post = (type?: string) => ask(a, MAC, { ...from, ...(type ? { "content-type": type } : {}) }, "/api/sessions/G1/answer", "POST").ok;
  expect([post("application/json"), post("application/json; charset=utf-8"), post()]).toEqual([true, true, true]);
  expect([post("text/plain"), post("application/x-www-form-urlencoded"), post("multipart/form-data; boundary=x")]).toEqual([false, false, false]);
  const get = (dest: string, path: string) => ask(a, MAC, { cookie: from.cookie, "sec-fetch-site": "same-origin", "sec-fetch-dest": dest }, path).ok;
  expect([get("empty", "/api/dev/feeds"), get("image", "/api/dev/feeds"), get("document", "/api/inventory"), get("script", "/api/inventory")]).toEqual([true, false, false, false]);
  for (const p of ["/api/media/art", "/api/deck/icon", "/api/attachment", "/api/projects/P1/raw"]) expect(get("image", p)).toBe(true);
});

test("nelle anteprime vale solo il cookie: un Bearer è del sito", () => {
  const a = open();
  const { token } = paired(a);
  expect(ask(a, IPAD, { authorization: `Bearer ${token}` }, "/", "GET", true).ok).toBe(false);
  expect(ask(a, IPAD, { cookie: `cell=${token}`, authorization: "Bearer del-sito" }, "/", "GET", true).ok).toBe(true);
});

test("dal Mac senza credenziale passano solo i webhook, e mai da un browser o da un nome che non è localhost", () => {
  const a = open();
  const hook = (path: string, h: Record<string, string> = {}, ip = MAC) => ask(a, ip, { host: "localhost:8787", ...h }, path, "POST");
  for (const p of ["/api/notify", "/api/push/visite", "/api/goto/agents"]) expect(hook(p)).toMatchObject({ ok: true, who: "webhook" });
  for (const p of ["/api/notify/clear", "/api/agents", "/api/clip", "/api/devices/code"]) expect(hook(p).ok).toBe(false);
  expect(hook("/api/notify", { host: "evil.example:8787" }).ok).toBe(false);
  expect(hook("/api/notify", { origin: "http://localhost:8787" }).ok).toBe(false);
  expect(hook("/api/notify", {}, IPAD).ok).toBe(false);
});

test("la chiave del Mac vale solo dal Mac e mai per le anteprime; i file sono solo dell'utente", () => {
  const a = open();
  const key = readFileSync(join(dir, "mac-key"), "utf8").trim();
  const h = { authorization: `Bearer ${key}` };
  expect(ask(a, MAC, h)).toMatchObject({ ok: true, who: "mac" });
  expect(ask(a, IPAD, h).ok).toBe(false);
  expect(ask(a, MAC, h, "/", "GET", true).ok).toBe(false);
  const { token } = paired(a);
  for (const f of ["mac-key", "devices.json"]) expect(statSync(join(dir, f)).mode & 0o777).toBe(0o600);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(readFileSync(join(dir, "devices.json"), "utf8")).not.toContain(token); // solo l'impronta
});

test("togliere un dispositivo chiude subito i suoi stream e non lo fa rientrare", async () => {
  const a = open();
  const { token, device } = paired(a);
  let stopped = false;
  const live = a.watch(
    new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("data: 1\n\n")), cancel: () => void (stopped = true) }), {
      headers: { "content-type": "text/event-stream" },
    }),
    device.id,
  );
  const r = live.body!.getReader();
  expect(new TextDecoder().decode((await r.read()).value)).toBe("data: 1\n\n");
  expect(a.list(device.id)[0]).toMatchObject({ me: true, online: true, name: "iPad" });
  expect(a.list()[0]).not.toHaveProperty("hash");
  let closed = 0;
  a.track(device.id, () => closed++);
  a.revoke(device.id);
  expect((await r.read()).done).toBe(true);
  expect([stopped, closed]).toEqual([true, 1]);
  expect(ask(a, IPAD, { cookie: `cell=${token}` }).ok).toBe(false);
  expect(ask(open(), IPAD, { cookie: `cell=${token}` }).ok).toBe(false); // anche dopo un riavvio
});

test("un dispositivo resta collegato dopo un riavvio, e scade dopo 90 giorni senza usarlo", () => {
  const { token } = paired(open());
  expect(ask(open(), IPAD, { cookie: `__Host-cell=${token}` }).ok).toBe(true);
  t += 91 * 86400_000;
  expect(ask(open(), IPAD, { cookie: `cell=${token}` }).ok).toBe(false);
});

test("una credenziale nell'indirizzo non vale mai", () => {
  const a = open();
  const { token } = paired(a);
  expect(ask(a, IPAD, {}, `/?token=${token}`).ok).toBe(false);
  expect(ask(a, IPAD, { cookie: `cell=${token}` }).ok).toBe(true);
});

test("devices.json rovinato: si ricollegano tutti", () => {
  const { token } = paired(open());
  writeFileSync(join(dir, "devices.json"), "{rotto");
  const log = console.error;
  console.error = () => {};
  const a = open();
  console.error = log;
  expect(ask(a, IPAD, { cookie: `cell=${token}` }).ok).toBe(false);
  expect(existsSync(join(dir, "devices.json.rotto"))).toBe(true);
});

test("cookie: la pagina non lo legge, gli altri siti non lo usano", () => {
  expect(setCookie("x", false)).toBe("cell=x; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000");
  expect(setCookie("x", true)).toStartWith("__Host-cell=x; Path=/; HttpOnly; SameSite=Strict;");
  expect(setCookie("x", true)).toEndWith("; Secure");
  expect(fromHere(new Request("http://a/", { headers: { host: "a" } }), true)).toBe(true); // curl, app Android
});

test("intestazioni: script solo dell'hub, niente dati verso altri siti, niente tipi indovinati", () => {
  const html = `<script>uno()</script><script type="module" src="/a.js"></script>`;
  expect(inlineHashes(html)).toHaveLength(1);
  const p = csp(html, "mac.tail.ts.net:8443");
  expect(p).toContain("img-src 'self' data: blob:;");
  expect(p).toContain("frame-src http://mac.tail.ts.net:* https://mac.tail.ts.net:*;");
  expect(p).not.toMatch(/script-src[^;]*unsafe/);
  expect(csp(html, "a; script-src *")).not.toContain("script-src *");
  expect(inlineHashes(PAIR_HTML)).toHaveLength(1);
  const r = harden(Response.json({}));
  expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  expect(r.headers.get("content-security-policy")).toContain("sandbox");
});
