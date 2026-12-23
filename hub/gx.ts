/**
 * Come l'hub parla con Ghostex sul Mac: la CLI `ghostex` e l'API HTTP locale di gxserver.
 */

const GHOSTEX = process.env.GHOSTEX ?? "ghostex";

export class CliError extends Error {}
export class BadRequest extends Error {}
/** Verbo o metodo che questa versione di Ghostex non conosce. */
export class Unsupported extends Error {}

/**
 * Ambiente per i comandi: senza le variabili della sessione Ghostex da cui è partito l'hub.
 * Con quelle, Ghostex scambia i messaggi del telefono per "Message from another agent" di quella sessione.
 */
export const CLEAN_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(ZMX_|GHOSTEX_(SESSION|GLOBAL_SESSION|PROMPT|GXSERVER))/.test(k)),
) as Record<string, string>;

export async function run(cmd: string[], timeoutMs = 15_000): Promise<string> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", env: CLEAN_ENV });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  if (code !== 0) {
    let msg = (err || out).trim();
    // La CLI con --json scrive l'errore come {"error": "...", "ok": false}: si tiene solo il messaggio
    try {
      const j = JSON.parse(msg.slice(msg.indexOf("{")));
      if (typeof j?.error === "string") msg = j.error;
    } catch {}
    msg = msg.slice(0, 400) || `exit ${code}`;
    if (/unknown command|unrecognized command/i.test(msg)) throw new Unsupported(`ghostex ${cmd[1]}: non supportato da questa versione`);
    throw new CliError(`${cmd[0].split("/").pop()} ${cmd[1] ?? ""}: ${msg}`);
  }
  return out;
}

/** `ghostex …` con argv diretto (niente shell, niente quoting). */
export async function cli(args: string[], timeoutMs?: number): Promise<string> {
  try {
    return await run([GHOSTEX, ...args], timeoutMs);
  } catch (e) {
    if ((e as { code?: string }).code !== "ENOENT") throw e;
    throw new CliError("Ghostex non è installato su questo Mac, e senza Cell non può funzionare: https://ghostex.dev");
  }
}

/** Come `cli`, ma restituisce l'oggetto JSON stampato (il primo `{` fino alla fine). */
export async function cliJson<T = Record<string, unknown>>(args: string[], timeoutMs?: number): Promise<T> {
  const out = await cli(args, timeoutMs);
  const start = out.indexOf("{");
  if (start < 0) throw new CliError(`ghostex ${args[0]}: nessun JSON nell'output`);
  const data = JSON.parse(out.slice(start)) as T & { ok?: boolean; error?: string };
  if (data.ok === false) throw new CliError(`ghostex ${args[0]}: ${data.error ?? "errore"}`);
  return data;
}

/** L'inizio di una risposta, senza tenere in memoria il resto: un server qualunque può mandarne senza fine. */
export async function readSome(r: Response, max: number): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = r.body?.getReader();
  while (reader && size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
  }
  await reader?.cancel().catch(() => {});
  return Buffer.concat(parts).subarray(0, max).toString("utf8");
}

/** Valori che possono iniziare con "-" vanno passati come `--flag=valore`. */
export const flag = (name: string, value: string) => `--${name}=${value}`;

// ------------------------------------------------------------------ gxserver HTTP

type Endpoint = { port: number; authToken: string; protocolVersion: number; capabilities: string[] };
let endpoint: Endpoint | null = null;

async function readEndpoint(): Promise<Endpoint> {
  // L'output contiene il token: non va mai loggato. Si usa l'ultima riga JSON.
  const out = await cli(["server", "endpoint"]);
  const line = out.trim().split("\n").reverse().find((l) => l.trim().startsWith("{"));
  if (!line) throw new CliError("ghostex server endpoint: risposta inattesa");
  const e = JSON.parse(line) as Partial<Endpoint>;
  if (!e.port || !e.authToken) throw new CliError("ghostex server endpoint: porta o token mancanti");
  return { port: e.port, authToken: e.authToken, protocolVersion: e.protocolVersion ?? 1, capabilities: e.capabilities ?? [] };
}

export async function gxEndpoint(): Promise<Endpoint> {
  endpoint ??= await readEndpoint();
  return endpoint;
}

export const hasCapability = async (name: string) => (await gxEndpoint()).capabilities.includes(name);

/** POST /api/<method> su gxserver, busta {"protocolVersion":1,"params":{…}}. */
export async function gx<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<T> {
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(method)) throw new BadRequest(`metodo non valido: ${method}`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const ep = await gxEndpoint();
    let r: Response;
    try {
      r = await fetch(`http://127.0.0.1:${ep.port}/api/${method}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ep.authToken}`,
          "content-type": "application/json",
          "x-gxserver-protocol-version": "1",
        },
        body: JSON.stringify({ protocolVersion: 1, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      // gxserver riavviato: porta o token cambiati
      endpoint = null;
      if (attempt === 0) continue;
      throw new CliError(`gxserver ${method}: ${(e as Error).message}`);
    }
    if (r.status === 401 && attempt === 0) {
      endpoint = null;
      continue;
    }
    const body = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: T; error?: string; message?: string };
    if (body.ok) return body.result as T;
    if (body.error === "notFound") throw new Unsupported(`gxserver ${method}: non supportato da questa versione`);
    throw new CliError(`gxserver ${method}: ${body.message ?? body.error ?? `HTTP ${r.status}`}`);
  }
  throw new CliError(`gxserver ${method}: non raggiungibile`);
}
