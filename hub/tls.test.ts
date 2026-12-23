import { expect, test } from "bun:test";
import { HTTPS_OFF, certsOff, cleanError, httpsLine, parseStatus, planCert, splitPem } from "./tls.ts";

// Forma di `tailscale status --json` (Tailscale 1.104 sul Mac, 30/11/2026), ridotta ai campi che servono
const status = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    Version: "1.104.5-t788384763-gd9218e278",
    BackendState: "Running",
    MagicDNSSuffix: "tail12ab34.ts.net",
    Self: { DNSName: "mac-di-prova.tail12ab34.ts.net.", HostName: "Mac di prova", TailscaleIPs: ["100.100.10.1"] },
    CertDomains: null,
    ...over,
  });

test("status --json: si legge anche con righe prima del JSON, se no null", () => {
  expect(parseStatus(status())?.Self?.DNSName).toBe("mac-di-prova.tail12ab34.ts.net.");
  expect(parseStatus(`Warning: client version mismatch\n${status()}`)?.BackendState).toBe("Running");
  expect(parseStatus("")).toBeNull();
  expect(parseStatus("failed to connect to local tailscaled")).toBeNull();
  expect(parseStatus("{ rotto")).toBeNull();
  expect(parseStatus("[1,2]")).toBeNull();
});

test("CertDomains null (HTTPS spento nel pannello): si aspetta, col link per accenderlo", () => {
  expect(planCert(parseStatus(status()))).toEqual({ wait: HTTPS_OFF });
  expect(planCert(parseStatus(status({ CertDomains: [] })))).toEqual({ wait: HTTPS_OFF });
  expect(planCert(parseStatus(status({ CertDomains: undefined })))).toEqual({ wait: HTTPS_OFF });
  expect(HTTPS_OFF).toContain("https://login.tailscale.com/admin/dns");
});

test("il dominio è quello del Mac, senza il punto finale", () => {
  const domain = "mac-di-prova.tail12ab34.ts.net";
  expect(planCert(parseStatus(status({ CertDomains: [domain] })))).toEqual({ domain });
  // il nome del Mac vince anche se non è il primo
  expect(planCert(parseStatus(status({ CertDomains: ["altro.tail12ab34.ts.net", `${domain}.`] })))).toEqual({ domain });
  // se il nome del Mac non c'è, il primo dei CertDomains
  expect(planCert(parseStatus(status({ Self: {}, CertDomains: ["Mac.Tail12ab34.ts.net"] })))).toEqual({ domain: "mac.tail12ab34.ts.net" });
});

test("niente domini strani passati alla CLI (un trattino iniziale sarebbe un flag)", () => {
  expect(planCert(parseStatus(status({ CertDomains: ["--serve-demo", "", "a b.ts.net", "*.tail.ts.net"] })))).toEqual({ wait: HTTPS_OFF });
  expect(planCert(parseStatus(status({ CertDomains: ["--serve-demo", "ok.tail.ts.net"] })))).toEqual({ domain: "ok.tail.ts.net" });
});

test("Tailscale fermo o stato illeggibile: si aspetta", () => {
  expect(planCert(parseStatus(status({ BackendState: "Stopped", CertDomains: ["mac.tail.ts.net"] })))).toEqual({
    wait: "https: Tailscale non è connesso (Stopped)",
  });
  expect("wait" in planCert(null)).toBe(true);
});

const CERT = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----";
const CHAIN = "-----BEGIN CERTIFICATE-----\nBBBB\n-----END CERTIFICATE-----";
const KEY = "-----BEGIN EC PRIVATE KEY-----\nSEGRETO\n-----END EC PRIVATE KEY-----";

test("PEM da stdout: certificato con la catena, e la chiave", () => {
  expect(splitPem(`${CERT}\n${CHAIN}\n${KEY}\n`)).toEqual({ cert: `${CERT}\n${CHAIN}\n`, key: `${KEY}\n` });
  expect(splitPem(`Warning: qualcosa\n${CERT}\n${KEY}`)).toEqual({ cert: `${CERT}\n`, key: `${KEY}\n` });
  expect(splitPem(CERT)).toBeNull();
  expect(splitPem(KEY)).toBeNull();
  expect(splitPem("")).toBeNull();
});

test("errori della CLI: l'ultima riga, senza data e senza PEM", () => {
  const off = "2026/11/30 15:33:45 500 Internal Server Error: your Tailscale account does not support getting TLS certs\n";
  expect(cleanError(off)).toBe("500 Internal Server Error: your Tailscale account does not support getting TLS certs");
  expect(certsOff(cleanError(off))).toBe(true);
  expect(certsOff("open /x/y.crt: operation not permitted")).toBe(false);
  expect(cleanError(`${KEY}\nboom`)).toBe("boom");
  expect(cleanError(`errore\n-----BEGIN PRIVATE KEY-----\nSEGRETO troncato`)).toBe("errore");
  expect(cleanError("")).toBe("errore sconosciuto");
  expect(cleanError("x".repeat(500))).toHaveLength(200);
});

test("la riga del log non porta il token", () => {
  const line = httpsLine("mac.tail.ts.net", 8443, new Date("2027-02-28T12:00:00Z"));
  expect(line).toContain("https://mac.tail.ts.net:8443/ ");
  expect(line).toMatch(/fino al 28\/0?2\/2027/);
});
