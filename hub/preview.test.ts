import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { etimeSeconds, keepPreviews, openPreview, probe, reopenPreviews, setPreviewTls } from "./project.ts";

// un certificato di prova (self-signed), fatto sul momento
const dir = mkdtempSync(join(tmpdir(), "cell-preview-"));
Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem")], { stderr: "ignore" });
const pair = { cert: readFileSync(join(dir, "c.pem"), "utf8"), key: readFileSync(join(dir, "k.pem"), "utf8") };
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// il sito in sviluppo: vieta di essere incorniciato e rimanda l'host che riceve
const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (req) =>
    new Response(`ciao da ${req.headers.get("host")}${new URL(req.url).pathname}`, {
      headers: { "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'; default-src 'self'" },
    }),
});
afterAll(() => site.stop(true));

const get = (url: string) => fetch(url, { tls: { rejectUnauthorized: false } } as RequestInit);

test("anteprima: solo http finché l'hub non ha un certificato, poi anche https sulla stessa porta http", async () => {
  const before = await openPreview(site.port as number, () => true);
  expect(before.tlsPort).toBeNull();
  expect(await (await get(`http://127.0.0.1:${before.proxyPort}/a`)).text()).toBe(`ciao da 127.0.0.1:${site.port}/a`);

  setPreviewTls(pair);
  const after = await openPreview(site.port as number, () => true);
  expect(after.proxyPort).toBe(before.proxyPort); // il telefono, già aperto in http, non perde la pagina
  expect(after.tlsPort).toBeNumber();
  const r = await get(`https://127.0.0.1:${after.tlsPort}/b`);
  expect(await r.text()).toBe(`ciao da 127.0.0.1:${site.port}/b`);
  // l'app lo mostra in un iframe: via i divieti di incorniciatura, il resto della CSP resta
  expect(r.headers.get("x-frame-options")).toBeNull();
  expect(r.headers.get("content-security-policy")?.trim()).toBe("default-src 'self'");
  // stessa anteprima, stesse porte
  expect(await openPreview(site.port as number, () => true)).toEqual(after);
  setPreviewTls(null);
});

test("anteprima: senza credenziale niente sito, né in http né in https", async () => {
  setPreviewTls(pair);
  const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("segreto") });
  const p = await openPreview(other.port as number, () => false);
  for (const url of [`http://127.0.0.1:${p.proxyPort}/`, `https://127.0.0.1:${p.tlsPort}/`]) {
    const r = await get(url);
    expect(r.status).toBe(401);
    expect(await r.text()).not.toContain("segreto");
  }
  other.stop(true);
  setPreviewTls(null);
});

test("anteprima: la credenziale dell'hub non arriva al sito, e il sito non può sostituirla", async () => {
  let got: string | null = "";
  const nosy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      got = req.headers.get("cookie");
      const h = new Headers();
      for (const c of ["tema=scuro; Path=/", "cell=finto; Path=/", "__Host-cell=finto; Path=/; Secure"]) h.append("set-cookie", c);
      return new Response("ok", { headers: h });
    },
  });
  const p = await openPreview(nosy.port as number, () => true);
  const r = await fetch(`http://127.0.0.1:${p.proxyPort}/`, { headers: { cookie: "cell=vera; __Host-cell=vera; tema=chiaro" } });
  expect(got as string | null).toBe("tema=chiaro");
  expect(r.headers.getSetCookie()).toEqual(["tema=scuro; Path=/"]);
  nosy.stop(true);
});

test("anteprima: anche un server che ascolta solo su IPv6, come Vite", async () => {
  const v6 = Bun.serve({ hostname: "::1", port: 0, fetch: (req) => new Response(`sei su ${req.headers.get("host")}`) });
  const p = await openPreview(v6.port as number, () => true);
  expect(await (await get(`http://127.0.0.1:${p.proxyPort}/`)).text()).toBe(`sei su localhost:${v6.port}`);
  v6.stop(true);
});

test("anteprima: i WebSocket del sito passano, con il loro token e il loro protocollo", async () => {
  const seen: string[] = [];
  const live = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      seen.push(`${new URL(req.url).search} ${req.headers.get("origin")} ${req.headers.get("cookie")}`);
      req.headers.set("sec-websocket-protocol", "vite-hmr"); // il sito sceglie il secondo dei due chiesti
      return srv.upgrade(req) ? undefined : new Response("solo ws", { status: 400 });
    },
    websocket: {
      open: (ws) => void ws.send("connesso"),
      message: (ws, m) => void (m === "chiudi" ? ws.close(4001, "fine") : ws.send(m)),
    },
  });
  // la credenziale dell'hub arriva dal cookie e si ferma qui; il token nell'url è del sito
  const p = await openPreview(live.port as number, (req) => !!req.headers.get("cookie")?.includes("cell=hub"));
  const url = `ws://127.0.0.1:${p.proxyPort}/?token=vite`;
  const headers = { cookie: "cell=hub; sito=1", origin: `http://127.0.0.1:${p.proxyPort}` };

  const got: unknown[] = [];
  const ws = new WebSocket(url, { headers, protocols: ["altro", "vite-hmr"] } as never);
  ws.binaryType = "arraybuffer";
  const closed = new Promise<CloseEvent>((done) => (ws.onclose = done));
  await new Promise<void>((done, fail) => {
    ws.onerror = () => fail(new Error("non collegato"));
    ws.onmessage = (e) => {
      got.push(typeof e.data === "string" ? e.data : [...new Uint8Array(e.data)]);
      if (got.length === 1) ws.send("eco");
      if (got.length === 2) ws.send(new Uint8Array([1, 2, 3]));
      if (got.length === 3) done();
    };
  });
  expect(got).toEqual(["connesso", "eco", [1, 2, 3]]);
  expect(ws.protocol).toBe("vite-hmr");
  expect(seen).toEqual([`?token=vite http://127.0.0.1:${live.port} sito=1`]);
  ws.send("chiudi");
  const end = await closed;
  expect([end.code, end.reason]).toEqual([4001, "fine"]);

  // da un'altra pagina, o senza credenziale, non ci si collega
  const refused = (h: Record<string, string>) =>
    new Promise<boolean>((done) => {
      const w = new WebSocket(url, { headers: h } as never);
      w.onopen = () => done(false);
      w.onerror = () => done(true);
    });
  expect(await refused({ ...headers, origin: "https://altro.example" })).toBe(true);
  expect(await refused({ origin: headers.origin })).toBe(true);
  expect(seen).toHaveLength(1);
  live.stop(true);
});

test("server accesi: il titolo si prende dalla pagina dove il sito rimanda, le altre porte non sono siti", async () => {
  const serve = (fetch: (req: Request) => Response) => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch });
  const html = (title: string) => new Response(`<title>${title}</title>`, { headers: { "content-type": "text/html" } });
  const login = serve((req) => (new URL(req.url).pathname === "/login" ? html("Accesso &amp; via") : new Response(null, { status: 307, headers: { location: "/login" } })));
  const api = serve(() => Response.json({ ok: true }));
  const away = serve(() => new Response(null, { status: 302, headers: { location: "http://192.0.2.1/" } }));
  const loop = serve(() => new Response(null, { status: 302, headers: { location: "/" } }));
  expect(await probe(login.port as number, 1)).toEqual({ web: true, title: "Accesso & via" });
  expect(await probe(api.port as number, 1)).toEqual({ web: false, title: null });
  expect(await probe(away.port as number, 1)).toEqual({ web: false, title: null });
  expect(await probe(loop.port as number, 1)).toEqual({ web: true, title: null });
  for (const s of [login, api, away, loop]) s.stop(true);
});

test("da quanto gira un processo (ps etime)", () => {
  expect(etimeSeconds("06:03")).toBe(363);
  expect(etimeSeconds("01:19:08")).toBe(4748);
  expect(etimeSeconds(" 10-18:05:39 ")).toBe(10 * 86400 + 18 * 3600 + 5 * 60 + 39);
  expect(etimeSeconds("")).toBeNull();
});

test("anteprima: dopo un riavvio dell'hub si riapre sulle stesse porte, anche se il certificato arriva dopo", async () => {
  const free = () => {
    const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const p = s.port as number;
    s.stop(true);
    return p;
  };
  const web = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("eccomi") });
  const was = { plain: free(), tls: free() };
  const file = join(dir, "porte.json");
  writeFileSync(file, JSON.stringify({ [web.port as number]: was }));
  setPreviewTls(null);
  await keepPreviews({ file, port: 1, tlsPort: 2, authorized: () => true });
  expect(await (await get(`http://127.0.0.1:${was.plain}/`)).text()).toBe("eccomi");
  setPreviewTls(pair);
  await reopenPreviews();
  expect(await (await get(`https://127.0.0.1:${was.tls}/`)).text()).toBe("eccomi");
  expect(JSON.parse(readFileSync(file, "utf8"))[web.port as number]).toEqual(was);
  // un sito nuovo si aggiunge al file
  const p = await openPreview(site.port as number, () => true);
  expect(JSON.parse(readFileSync(file, "utf8"))[site.port as number]).toEqual({ plain: p.proxyPort, tls: p.tlsPort });
  web.stop(true);
  setPreviewTls(null);
});
