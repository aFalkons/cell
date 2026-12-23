// Test di musica e volume: lettura di media-control e di osascript, controlli sulle richieste del telefono.
// I comandi sono finti (un piccolo Mac in memoria): niente musica fermata, niente volume cambiato davvero.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  applyStreamLine,
  commandArgs,
  elapsedAt,
  mediaApi,
  parseGet,
  parseVolumeSettings,
  pickApp,
  setDeps,
  snapshot,
  sniffImage,
  toMedia,
  toVolume,
  volumePlan,
  type Media,
  type Raw,
  type Run,
  type Volume,
} from "./media.ts";

// Forma presa da `media-control get --micros` 0.9.0 con un video su Dia (26/11/2026), copertina accorciata
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString("base64");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
const DIA: Raw = {
  durationMicros: 7245721000,
  timestampEpochMicros: 1795722763539003,
  album: "",
  elapsedTimeMicros: 1858507125,
  playbackRate: 1,
  supportedCommands: [
    { id: 0, name: "Play", enabled: true },
    { id: 1, name: "Pause", enabled: true },
    { id: 2, name: "TogglePlayPause", enabled: true },
    { id: 3, name: "Stop", enabled: true },
    { id: 24, enabled: true, name: "SeekToPlaybackPosition" },
  ],
  bundleIdentifier: "company.thebrowser.dia",
  processIdentifier: 6929,
  title: 'EXOPOLIS S1 E2: "In Fuga" | Daggerheart',
  artist: "InnTale",
  artworkData: JPEG,
  artworkMimeType: "image/jpeg",
  contentItemIdentifier: "7069496E-ABCB-49A2-8598-72708176E822",
  playing: true,
};
const line = (diff: boolean, payload: unknown) => JSON.stringify({ type: "data", diff, payload });

describe("media-control: righe dello stream", () => {
  test("diff:false è lo stato intero", () => {
    expect(applyStreamLine(null, line(false, DIA))).toEqual(DIA);
  });

  test("diff:true cambia solo i campi arrivati, null li toglie", () => {
    const prev = applyStreamLine(null, line(false, DIA));
    const next = applyStreamLine(prev, line(true, { playing: false, playbackRate: 0, artworkData: null, artworkMimeType: null }))!;
    expect(next.playing).toBe(false);
    expect(next.playbackRate).toBe(0);
    expect(next.title).toBe(DIA.title);
    expect("artworkData" in next).toBe(false);
    expect("artworkMimeType" in next).toBe(false);
    expect(prev!.playing).toBe(true); // lo stato di prima non si tocca
  });

  test("un diff senza stato prima vale come stato intero, senza i null", () => {
    expect(applyStreamLine(null, line(true, { title: "x", album: null }))).toEqual({ title: "x" });
  });

  test("payload vuoto: non suona niente", () => {
    const prev = applyStreamLine(null, line(false, DIA));
    expect(applyStreamLine(prev, line(false, {}))).toEqual({});
    expect(toMedia({}, { now: 5 })).toEqual({
      available: true,
      playing: false,
      app: null,
      bundleId: null,
      title: null,
      artist: null,
      album: null,
      duration: null,
      elapsed: null,
      at: 5,
      rate: 0,
      artId: null,
      canSeek: false,
      canSkip: false,
    });
  });

  test("righe rotte o di altro tipo lasciano lo stato com'era", () => {
    const prev = { title: "a" };
    expect(applyStreamLine(prev, "{non json")).toBe(prev);
    expect(applyStreamLine(prev, JSON.stringify({ type: "error", payload: {} }))).toBe(prev);
    expect(applyStreamLine(null, "")).toBeNull();
  });
});

describe("media-control: get e Media", () => {
  test("get: oggetto, lista (--bundle-id) o niente", () => {
    expect(parseGet(JSON.stringify(DIA)).title).toBe(DIA.title);
    expect(parseGet(JSON.stringify([{ title: "t" }]))).toEqual({ title: "t" });
    expect(parseGet("null\n")).toEqual({});
    expect(parseGet("")).toEqual({});
    expect(parseGet("[]")).toEqual({});
  });

  test("tempi in microsecondi, stringhe vuote a null, comandi supportati", () => {
    const m = toMedia(DIA, { app: "Dia", artId: "abc", now: 0 });
    expect(m).toEqual({
      available: true,
      playing: true,
      app: "Dia",
      bundleId: "company.thebrowser.dia",
      title: 'EXOPOLIS S1 E2: "In Fuga" | Daggerheart',
      artist: "InnTale",
      album: null,
      duration: 7245.721,
      elapsed: 1858.507,
      at: 1795722763539,
      rate: 1,
      artId: "abc",
      canSeek: true,
      canSkip: false,
    });
  });

  test("senza --micros: secondi e data ISO", () => {
    const m = toMedia({ title: "t", duration: 200, elapsedTime: 10.5, timestamp: "2026-11-26T19:52:43Z", playbackRate: 1, playing: true }, { now: 0 });
    expect(m).toMatchObject({ duration: 200, elapsed: 10.5, at: Date.parse("2026-11-26T19:52:43Z") });
  });

  test("avanti/indietro e durata zero (dirette)", () => {
    const m = toMedia({ title: "t", durationMicros: 0, supportedCommands: [{ id: 4, name: "NextTrack", enabled: true }] }, { now: 9 });
    expect(m).toMatchObject({ canSkip: true, canSeek: false, duration: null, elapsed: null, at: 9, playing: false, rate: 0 });
    const off = toMedia({ title: "t", supportedCommands: [{ id: 5, name: "PreviousTrack", enabled: false }] }, { now: 0 });
    expect(off.canSkip).toBe(false);
  });

  test("playing assente: si guarda la velocità", () => {
    expect(toMedia({ title: "t", playbackRate: 1 }, { now: 0 })).toMatchObject({ playing: true, rate: 1 });
    expect(toMedia({ title: "t", playbackRate: 0 }, { now: 0 })).toMatchObject({ playing: false });
  });
});

describe("posizione nel brano", () => {
  const base = { elapsed: 10, at: 1_000_000, duration: 100, playing: true, rate: 1 };

  test("avanza con il tempo mentre suona", () => {
    expect(elapsedAt(base, 1_002_500)).toBe(12.5);
  });

  test("ferma in pausa", () => {
    expect(elapsedAt({ ...base, playing: false }, 1_060_000)).toBe(10);
  });

  test("rispetta la velocità", () => {
    expect(elapsedAt({ ...base, rate: 2 }, 1_001_000)).toBe(12);
    expect(elapsedAt({ ...base, rate: 0.5 }, 1_002_000)).toBe(11);
  });

  test("non va oltre la durata né sotto zero; senza posizione resta null", () => {
    expect(elapsedAt(base, 1_500_000)).toBe(100);
    expect(elapsedAt({ ...base, duration: null }, 1_500_000)).toBe(510);
    expect(elapsedAt({ ...base, rate: -1 }, 1_500_000)).toBe(0);
    expect(elapsedAt({ ...base, elapsed: null }, 1_500_000)).toBeNull();
  });

  test("snapshot porta la posizione ad adesso, e il telefono ricalcola uguale", () => {
    const m = toMedia(DIA, { now: 0 });
    const s = snapshot(m, m.at + 4_000);
    expect(s.at).toBe(m.at + 4_000);
    expect(s.elapsed).toBe(1862.507);
    expect(elapsedAt(s, s.at + 1_000)).toBeCloseTo(elapsedAt(m, m.at + 5_000)!, 6);
  });
});

describe("copertine e nomi delle app", () => {
  test("JPEG e PNG dai primi byte", () => {
    expect(sniffImage(Buffer.from(JPEG, "base64"))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from(PNG, "base64"), "image/jpeg")).toBe("image/png");
    expect(sniffImage(new Uint8Array([1, 2, 3]), "image/webp")).toBe("image/webp");
    expect(sniffImage(new Uint8Array([1, 2, 3]), "text/html")).toBe("application/octet-stream");
  });

  test("da Spotlight: prima /Applications, mai un'app dentro un'altra", () => {
    expect(pickApp(["/Applications/Dia.app", ""])).toBe("Dia");
    expect(pickApp(["/Users/me/build/YouTube Music.app", "/Applications/YouTube Music.app"])).toBe("YouTube Music");
    expect(pickApp(["/Applications/X.app/Contents/Helpers/X Helper.app", "/Applications/X.app"])).toBe("X");
    expect(pickApp(["/Users/me/note.txt"])).toBeNull();
  });
});

describe("volume", () => {
  test("get volume settings", () => {
    expect(parseVolumeSettings("output volume:69, input volume:27, alert volume:100, output muted:false\n")).toEqual({ output: 69, input: 27, muted: false });
    expect(parseVolumeSettings("output volume:0, input volume:0, alert volume:100, output muted:true")).toEqual({ output: 0, input: 0, muted: true });
    // uscite senza volume regolabile
    expect(parseVolumeSettings("output volume:missing value, input volume:missing value, alert volume:100, output muted:missing value")).toEqual({
      output: null,
      input: null,
      muted: false,
    });
  });

  test("Volume con le uscite e quella attuale", () => {
    const v = toVolume("output volume:69, input volume:0, alert volume:100, output muted:false", "Altoparlanti MacBook Pro\nAirPods\n\n", "AirPods\n");
    expect(v).toEqual({
      output: 69,
      muted: false,
      input: 0,
      inputMuted: true,
      devices: [
        { name: "Altoparlanti MacBook Pro", current: false },
        { name: "AirPods", current: true },
      ],
    });
  });

  const cur: Volume = { output: 69, muted: false, input: 27, inputMuted: false, devices: [{ name: "Altoparlanti MacBook Pro", current: true }, { name: "AirPods", current: false }] };

  test("numeri limitati a 0-100 e interi", () => {
    expect(volumePlan({ output: 150, input: -3 }, cur, null).script).toEqual(["set volume output volume 100", "set volume input volume 0"]);
    expect(volumePlan({ output: 33.6, muted: true }, cur, null).script).toEqual(["set volume output volume 34", "set volume output muted true"]);
    expect(volumePlan({}, cur, null)).toEqual({ device: null, script: [], remember: null });
  });

  test("valori sbagliati: errore, niente comandi", () => {
    for (const b of [{ output: "50" }, { output: Number.NaN }, { output: null }, { input: Infinity }, { muted: "true" }, { inputMuted: 1 }, { device: "Cuffie" }, { device: 3 }])
      expect(() => volumePlan(b as Record<string, unknown>, cur, null)).toThrow();
  });

  test("uscita: solo una di quelle elencate", () => {
    expect(volumePlan({ device: "AirPods" }, cur, null).device).toBe("AirPods");
  });

  test("microfono muto: si ricorda il volume e si mette a 0; togliendo il muto torna", () => {
    const muted = volumePlan({ inputMuted: true }, cur, null);
    expect(muted).toEqual({ device: null, script: ["set volume input volume 0"], remember: 27 });
    const zero = { ...cur, input: 0, inputMuted: true };
    expect(volumePlan({ inputMuted: false }, zero, 27).script).toEqual(["set volume input volume 27"]);
    expect(volumePlan({ inputMuted: false }, zero, null).script).toEqual(["set volume input volume 70"]);
    // già acceso: non si cambia niente
    expect(volumePlan({ inputMuted: false }, cur, 50).script).toEqual([]);
    // già a 0: non si dimentica il valore di prima
    expect(volumePlan({ inputMuted: true }, zero, 40).remember).toBe(40);
  });
});

describe("comandi", () => {
  test("azioni note e posizione dentro il brano", () => {
    expect(commandArgs({ action: "toggle" })).toEqual(["toggle-play-pause"]);
    expect(commandArgs({ action: "next" })).toEqual(["next-track"]);
    expect(commandArgs({ action: "previous" })).toEqual(["previous-track"]);
    expect(commandArgs({ action: "seek", position: 12.34567 })).toEqual(["seek", "12.346"]);
    expect(commandArgs({ action: "seek", position: -4 })).toEqual(["seek", "0"]);
    expect(commandArgs({ action: "seek", position: 900 }, 200)).toEqual(["seek", "200"]);
  });

  test("azioni sconosciute o posizioni sbagliate: errore", () => {
    for (const b of [{}, { action: "stop" }, { action: "constructor" }, { action: "toString" }, { action: "seek" }, { action: "seek", position: "10" }, { action: "seek", position: Number.NaN }])
      expect(() => commandArgs(b)).toThrow();
  });
});

// ------------------------------------------------------------------ dalle rotte, con un Mac finto

type Fake = { output: number; muted: boolean; input: number; device: string; media: Raw | null; calls: string[][] };
let mac: Fake;

function fakeRun(cmd: string[]): Promise<Run> {
  mac.calls.push(cmd);
  const ok = (out = ""): Run => ({ code: 0, out, err: "" });
  const [bin, ...args] = cmd;
  if (bin === "/usr/bin/osascript") {
    if (args[1] === "get volume settings") return Promise.resolve(ok(`output volume:${mac.output}, input volume:${mac.input}, alert volume:100, output muted:${mac.muted}\n`));
    for (let i = 1; i < args.length; i += 2) {
      const m = args[i].match(/^set volume (output volume|input volume|output muted) (\w+)$/);
      if (!m) return Promise.resolve({ code: 1, out: "", err: "sintassi" });
      if (m[1] === "output volume") mac.output = Number(m[2]);
      if (m[1] === "input volume") mac.input = Number(m[2]);
      if (m[1] === "output muted") mac.muted = m[2] === "true";
    }
    return Promise.resolve(ok());
  }
  if (bin === "/fake/SwitchAudioSource") {
    const input = args.includes("input");
    if (args[0] === "-a") return Promise.resolve(ok(input ? "Microfono MacBook Pro\nMicrofono di iPhone\n" : "Altoparlanti MacBook Pro\nAirPods\n"));
    if (args[0] === "-c") return Promise.resolve(ok(input ? "Microfono MacBook Pro\n" : `${mac.device}\n`));
    if (args[0] === "-s") {
      mac.device = args[1];
      return Promise.resolve(ok(`output audio device set to "${args[1]}"\n`));
    }
  }
  if (bin === "/fake/media-control") return Promise.resolve(ok(args[0] === "get" ? `${mac.media ? JSON.stringify(mac.media) : "null"}\n` : ""));
  if (bin === "/usr/bin/mdfind") return Promise.resolve(ok("/Applications/Dia.app\n"));
  return Promise.resolve({ code: 127, out: "", err: "comando sconosciuto" });
}

const which = (name: string) => (name === "media-control" || name === "SwitchAudioSource" ? `/fake/${name}` : null);
const call = async (method: string, path: string, b?: unknown) => {
  const url = new URL(`http://hub${path}`);
  const res = await mediaApi(new Request(url.href, { method, body: b === undefined ? undefined : JSON.stringify(b) }), url);
  return { res, data: res && res.headers.get("content-type")?.includes("json") ? await res.json() : null };
};

beforeEach(() => {
  mac = { output: 69, muted: false, input: 27, device: "Altoparlanti MacBook Pro", media: DIA, calls: [] };
  setDeps({ run: (c) => fakeRun(c), which, settle: 0, reuse: 0 });
});
afterAll(() => setDeps());

describe("rotte", () => {
  test("percorsi non suoi: null", async () => {
    expect((await call("GET", "/api/inventory")).res).toBeNull();
    expect((await call("GET", "/api/media/altro")).res).toBeNull();
    expect((await call("GET", "/api/volumes")).res).toBeNull();
  });

  test("GET /api/media e la copertina", async () => {
    const { data } = await call("GET", "/api/media");
    const m = data as Media;
    expect(m).toMatchObject({ available: true, playing: true, app: "Dia", bundleId: "company.thebrowser.dia", artist: "InnTale", canSeek: true });
    expect(m.artId).toMatch(/^[0-9a-f]{12}$/);
    const art = (await call("GET", `/api/media/art?id=${m.artId}`)).res!;
    expect(art.status).toBe(200);
    expect(art.headers.get("content-type")).toBe("image/jpeg");
    expect(art.headers.get("cache-control")).toBe("max-age=86400");
    expect(new Uint8Array(await art.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(JPEG, "base64")));
    expect((await call("GET", "/api/media/art?id=000000000000")).res!.status).toBe(404);
  });

  test("le ultime 5 copertine restano, la sesta più vecchia no", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      mac.media = { ...DIA, title: `t${i}`, artworkData: Buffer.from([0x89, 0x50, 0x4e, 0x47, i]).toString("base64") };
      ids.push(((await call("GET", "/api/media")).data as Media).artId!);
    }
    expect(new Set(ids).size).toBe(7);
    expect((await call("GET", `/api/media/art?id=${ids[0]}`)).res!.status).toBe(404);
    expect((await call("GET", `/api/media/art?id=${ids[1]}`)).res!.status).toBe(404);
    expect((await call("GET", `/api/media/art?id=${ids[2]}`)).res!.status).toBe(200);
    expect((await call("GET", `/api/media/art?id=${ids[6]}`)).res!.headers.get("content-type")).toBe("image/png");
  });

  test("niente in riproduzione", async () => {
    mac.media = null;
    expect((await call("GET", "/api/media")).data).toMatchObject({ available: true, playing: false, title: null, artId: null, canSeek: false, canSkip: false });
  });

  test("media-control non installato: available false, nessun crash", async () => {
    setDeps({ run: (c) => fakeRun(c), which: () => null, settle: 0, reuse: 0 });
    const { res, data } = await call("GET", "/api/media");
    expect(res!.status).toBe(200);
    expect(data).toMatchObject({ available: false, playing: false, title: null });
    expect(typeof (data as Media).error).toBe("string");
    expect((await call("POST", "/api/media/command", { action: "toggle" })).res!.status).toBe(503);
  });

  test("comando: argv di media-control e stato riletto", async () => {
    const { res, data } = await call("POST", "/api/media/command", { action: "seek", position: 99999 });
    expect(res!.status).toBe(200);
    expect(mac.calls).toContainEqual(["/fake/media-control", "seek", "7245.721"]);
    expect(data).toMatchObject({ ok: true, media: { title: DIA.title } });
  });

  test("comando sbagliato: 400 e nessun comando lanciato", async () => {
    for (const b of [{ action: "explode" }, { action: "seek" }, "testo"]) {
      const { res, data } = await call("POST", "/api/media/command", b);
      expect(res!.status).toBe(400);
      expect(typeof (data as { error: string }).error).toBe("string");
    }
    expect(mac.calls.filter((c) => c[0] === "/fake/media-control")).toEqual([]);
    expect((await call("GET", "/api/media/command")).res!.status).toBe(405);
  });

  test("GET /api/volume", async () => {
    expect((await call("GET", "/api/volume")).data).toEqual({
      output: 69,
      muted: false,
      input: 27,
      inputMuted: false,
      devices: [
        { name: "Altoparlanti MacBook Pro", current: true },
        { name: "AirPods", current: false },
      ],
      inputs: [
        { name: "Microfono MacBook Pro", current: true },
        { name: "Microfono di iPhone", current: false },
      ],
    });
  });

  test("POST /api/volume: cambio del microfono", async () => {
    const { res } = await call("POST", "/api/volume", { inputDevice: "Microfono di iPhone" });
    expect(res!.status).toBe(200);
    expect(mac.calls).toContainEqual(["/fake/SwitchAudioSource", "-s", "Microfono di iPhone", "-t", "input"]);
    expect((await call("POST", "/api/volume", { inputDevice: "Microfono finto" })).res!.status).toBe(400);
  });

  test("POST /api/volume: errori 400 senza toccare niente", async () => {
    for (const b of [{ output: "forte" }, { device: "Cuffie inesistenti" }, { inputMuted: "si" }]) {
      const { res } = await call("POST", "/api/volume", b);
      expect(res!.status).toBe(400);
    }
    expect(mac.calls.filter((c) => c[0] === "/usr/bin/osascript" && c[2] !== "get volume settings")).toEqual([]);
    expect(mac.calls.filter((c) => c[1] === "-s")).toEqual([]);
  });

  test("POST /api/volume: microfono muto e ritorno al valore di prima", async () => {
    const muted = (await call("POST", "/api/volume", { inputMuted: true })).data as Volume;
    expect(mac.calls).toContainEqual(["/usr/bin/osascript", "-e", "set volume input volume 0"]);
    expect(muted).toMatchObject({ input: 0, inputMuted: true });
    const back = (await call("POST", "/api/volume", { inputMuted: false })).data as Volume;
    expect(mac.calls).toContainEqual(["/usr/bin/osascript", "-e", "set volume input volume 27"]);
    expect(back).toMatchObject({ input: 27, inputMuted: false });
  });

  test("POST /api/volume: prima l'uscita (argv, niente shell), poi il volume", async () => {
    const v = (await call("POST", "/api/volume", { device: "AirPods", output: 40.4, muted: true, input: 55 })).data as Volume;
    const sets = mac.calls.filter((c) => c[1] === "-s" || (c[0] === "/usr/bin/osascript" && c[2] !== "get volume settings"));
    expect(sets).toEqual([
      ["/fake/SwitchAudioSource", "-s", "AirPods", "-t", "output"],
      ["/usr/bin/osascript", "-e", "set volume output volume 40", "-e", "set volume output muted true", "-e", "set volume input volume 55"],
    ]);
    expect(v).toMatchObject({ output: 40, muted: true, input: 55, devices: [{ current: false }, { current: true }] });
  });
});
