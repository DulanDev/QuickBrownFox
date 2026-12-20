/** The Daemon and the extension meet on the first free port of a short list (ADR 0012). */
import {
  ExtensionMethods,
  RpcPeer,
  SignedChannel,
  Signer,
  channelId,
  randomHex,
  type Hello,
  type LinkMessage,
} from "@quickbrownfox/protocol";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { isProcessAlive, pairThroughPopup, pairingCode, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

type Ports = [number, number, number];

let harness: Harness | undefined;
const programs: { close(): void }[] = [];
afterEach(async () => {
  for (const program of programs.splice(0)) program.close();
  await harness?.close();
  harness = undefined;
});

/** A harness whose Daemon and extension have three ports to choose from. */
async function startWithList(): Promise<{ harness: Harness; ports: Ports }> {
  harness = await startHarness({ ports: 3 });
  return { harness, ports: harness.extensionPorts as Ports };
}

/** Another program that takes WebSockets on `port`. `onConnection` is how it talks. */
async function program(port: number, onConnection: (ws: WebSocket) => void = () => {}) {
  const server = new WebSocketServer({ host: "127.0.0.1", port });
  const close = () => {
    for (const ws of server.clients) ws.terminate();
    server.close();
  };
  programs.push({ close });
  server.on("connection", (ws) => {
    ws.on("error", () => {});
    onConnection(ws);
  });
  await once(server, "listening");
  return { close };
}

/**
 * Another add-on's MCP server. Like Browser Control MCP's, it takes any
 * WebSocket, answers nothing to a message it doesn't know, and crashes on one
 * without a payload.
 */
async function anotherMcpServer(port: number) {
  let crashed = false;
  const { close } = await program(port, (ws) => {
    ws.on("message", (data) => {
      if ("payload" in (JSON.parse(String(data)) as object)) return;
      crashed = true;
      close();
    });
  });
  return { close, crashed: () => crashed };
}

/** A program that takes connections and never says a word, not even the WebSocket's own greeting. */
async function silentProgram(port: number): Promise<void> {
  const sockets = new Set<{ destroy(): void }>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
  });
  programs.push({
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
}

/** A program that answers hello as the Daemon does, and keeps what else it was sent. */
async function impostor(port: number, welcome: { paired: boolean }) {
  const heard: unknown[] = [];
  await program(port, (ws) => {
    ws.on("message", (data) => {
      const message = JSON.parse(String(data)) as LinkMessage;
      if (message.type !== "hello") return void heard.push(message);
      ws.send(JSON.stringify({ type: "welcome", nonce: randomHex(16), ...welcome }));
    });
  });
  return { heard };
}

/**
 * A program that passes every message on to the Daemon on `to`, and back, and reads them all.
 * One that `holdsOn` keeps its connection to the Daemon when the extension leaves.
 */
async function goBetween(port: number, to: number, { holdsOn = false } = {}) {
  const read: string[] = [];
  await program(port, (ws) => {
    const upstream = new WebSocket(`ws://127.0.0.1:${to}`, { origin: "moz-extension://go-between" });
    const opened = once(upstream, "open").catch(() => ws.close());
    const pass = (from: WebSocket, onto: WebSocket) => {
      from.on("message", (data) => {
        read.push(String(data));
        void opened.then(() => onto.readyState === WebSocket.OPEN && onto.send(String(data)));
      });
      from.on("error", () => {});
    };
    pass(ws, upstream);
    pass(upstream, ws);
    if (!holdsOn) ws.on("close", () => upstream.close());
    upstream.on("close", () => ws.close());
  });
  return { read };
}

/** The Pairing key the Daemon keeps. */
async function pairingKey(home: string): Promise<string> {
  return (JSON.parse(await readFile(join(home, "pairing.json"), "utf8")) as { key: string }).key;
}

async function stopDaemon(harness: Harness): Promise<void> {
  const { pid } = await harness.daemonInfo();
  process.kill(pid, "SIGTERM");
  await expect.poll(() => isProcessAlive(pid), { timeout: 10_000 }).toBe(false);
}

const popupShows = async (firefox: Firefox, shows: RegExp) => (await firefox.openPopup()).waitForText(shows);
const connectedOn = (port: number) => new RegExp(`Connected to the QuickBrownFox Daemon on port ${port}\\.`);
const onPort = (port: number) => (reply: { text: string }) => reply.text.includes(`extension connected`) && reply.text.includes(` on port ${port}`);

/** Save `port` in the popup, as the user does. */
async function savePort(firefox: Firefox, port: number, shows: RegExp): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.fill("Port", String(port));
  await popup.click("Save port");
  await popup.waitForText(shows);
}

/** A paired Firefox, with the Daemon on the first port, which has then been stopped. */
async function pairedThenStopped() {
  const { harness, ports } = await startWithList();
  const app = await harness.connectApp("Test App");
  const firefox = await harness.launchFirefox();
  await pairThroughPopup(app, firefox);
  expect((await harness.daemonInfo()).extensionPort).toBe(ports[0]);
  await app.close();
  await stopDaemon(harness);
  return { harness, ports, firefox };
}

describe("another program is on the first port", () => {
  it("lets a new user pair without changing anything, and leaves the other program running", async () => {
    const { harness, ports } = await startWithList();
    const other = await anotherMcpServer(ports[0]);
    const app = await harness.connectApp("Test App");
    const firefox = await harness.launchFirefox();

    await pairThroughPopup(app, firefox);

    expect((await app.browser("status")).text).toContain(`on port ${ports[1]}`);
    await popupShows(firefox, connectedOn(ports[1]));
    expect(other.crashed()).toBe(false);
  });

  it("names the Daemon's own port to an App while the extension is away, and the list in the popup while the Daemon is", async () => {
    const { harness, ports } = await startWithList();
    await anotherMcpServer(ports[0]);
    const firefox = await harness.launchFirefox();
    await popupShows(firefox, new RegExp(`Waiting for the QuickBrownFox Daemon on ports ${ports[0]}, ${ports[1]} or ${ports[2]}\\.`));
    await firefox.exit();

    const reply = await (await harness.connectApp("Test App")).browser("status");

    expect(reply.text).toMatch(new RegExp(`extension not connected.*This Daemon is on port ${ports[1]}:`));
  });

  it("finds the Daemon within 5 seconds of its start, on the last port, past programs that say nothing", async () => {
    const { harness, ports } = await startWithList();
    await silentProgram(ports[0]);
    await anotherMcpServer(ports[1]);
    const firefox = await harness.launchFirefox();
    await popupShows(firefox, /Waiting for the QuickBrownFox Daemon/);
    // Long enough for the extension's own retries to be as far apart as they get.
    await new Promise((resolve) => setTimeout(resolve, 12_000));

    const app = await harness.connectApp("Test App");

    // One more for a slow computer: the Daemon's start is counted in too.
    await app.waitForBrowser("status", (r) => /not paired/i.test(r.text), 6_000);
    expect((await harness.daemonInfo()).extensionPort).toBe(ports[2]);
  }, 90_000);
});

describe("the Daemon chooses its port", () => {
  it("names every port to the App when none is free", async () => {
    const { harness, ports } = await startWithList();
    for (const port of ports) await anotherMcpServer(port);

    const error = await harness.connectApp("Test App").then(
      () => undefined,
      (e: Error) => e,
    );

    expect(error?.message).toContain(`ports ${ports[0]}, ${ports[1]} and ${ports[2]} are all in use`);
    expect(error?.message).toMatch(/Set QUICKBROWNFOX_PORT in this App's MCP config/);
  });

  it("is one for all Apps, also when they start at once", async () => {
    const { harness } = await startWithList();

    const apps = await Promise.all([1, 2, 3, 4, 5].map((n) => harness.connectApp(`App ${n}`)));

    const { pid } = await harness.daemonInfo();
    const log = await readFile(join(harness.home, "daemon.log"), "utf8");
    expect([...log.matchAll(/started: pid (\d+)/g)].map(([, started]) => Number(started))).toEqual([pid]);
    for (const app of apps) expect((await app.browser("help")).isError).toBe(false);
  });

  it("starts although one that was killed left its lock behind", async () => {
    const { harness } = await startWithList();
    const killed = spawn(process.execPath, ["-e", ""]);
    await once(killed, "exit");
    await writeFile(join(harness.home, "daemon.lock"), String(killed.pid));

    const app = await harness.connectApp("Test App");

    expect((await app.browser("help")).isError).toBe(false);
    expect(await readdir(harness.home)).not.toContain("daemon.lock");
  });

  it("is only the one the user set, when that one is in use", async () => {
    const { harness } = await startWithList();
    const [taken] = harness.extensionPorts as Ports;
    await anotherMcpServer(taken);

    await expect(harness.connectApp("Test App", taken)).rejects.toThrow(`port ${taken} is already in use`);
  });
});

describe("a paired extension", () => {
  it("finds the Daemon again on another port, and back, without pairing anew", async () => {
    const { harness, ports, firefox } = await pairedThenStopped();
    const other = await anotherMcpServer(ports[0]);

    const moved = await harness.connectApp("Test App");
    await moved.waitForBrowser("status", onPort(ports[1]));
    await popupShows(firefox, connectedOn(ports[1]));

    await moved.close();
    await stopDaemon(harness);
    other.close();
    await (await harness.connectApp("Test App")).waitForBrowser("status", onPort(ports[0]));
  }, 90_000);

  it.each([
    { says: "that it knows the Pairing", paired: true, shown: /The program on port \d+ can't prove that it is/ },
    { says: "that this profile is not paired", paired: false, shown: /The Daemon no longer knows this Firefox profile/ },
  ])("leaves a program on the first port that says $says for the Daemon that can prove it", async ({ paired, shown }) => {
    const { harness, ports, firefox } = await pairedThenStopped();
    await impostor(ports[0], { paired });
    // It is the only one to answer for a while.
    await popupShows(firefox, shown);

    const app = await harness.connectApp("Test App");

    await app.waitForBrowser("status", onPort(ports[1]), 10_000);
    expect(await popupShows(firefox, connectedOn(ports[1]))).toMatch(/^Paired\. AI apps/m);
  }, 90_000);

  it("gives nothing to a program that passes its messages on to the Daemon", async () => {
    const { harness, ports, firefox } = await pairedThenStopped();
    const between = await goBetween(ports[0], ports[1], { holdsOn: true });
    const app = await harness.connectApp("Test App");

    await app.waitForBrowser("status", onPort(ports[1]), 15_000);
    await popupShows(firefox, connectedOn(ports[1]));
    await app.browser("tab list");

    // It saw the greeting, and the question which port the Daemon is on. No answer to any call of the Daemon's.
    const signed = between.read.map((text) => JSON.parse(text) as { type: string; payload?: string }).filter(({ type }) => type === "signed");
    const payloads = signed.map(({ payload }) => JSON.parse(payload!) as { method?: string; result?: unknown });
    expect(payloads.some(({ method }) => method === "link.port")).toBe(true);
    expect(payloads.filter(({ method, result }) => method === undefined && JSON.stringify(result) !== JSON.stringify({ port: ports[1] }))).toEqual([]);
  }, 90_000);

  it("reaches no Daemon through a program that passes messages on, also on a port the user saved", async () => {
    const { harness, ports, firefox } = await pairedThenStopped();
    await savePort(firefox, ports[0], /Waiting for the QuickBrownFox Daemon/);
    const between = await goBetween(ports[0], ports[1], { holdsOn: true });
    const app = await harness.connectApp("Test App");

    await popupShows(firefox, new RegExp(`The program on port ${ports[0]} can't prove that it is`));

    expect((await app.browser("status")).text).toMatch(new RegExp(`This Daemon is on port ${ports[1]}`));
    expect(between.read.join("\n")).not.toMatch(/extensionVersion/);
  }, 90_000);

  it("takes a 0.2.0 Daemon on the first port, which can't say where it is, and no such Daemon elsewhere", async () => {
    const { harness, ports, firefox } = await pairedThenStopped();
    const key = await pairingKey(harness.home);
    const elsewhere = await daemonOf020(ports[1], key);
    await elsewhere.greeted();
    await popupShows(firefox, new RegExp(`The program on port ${ports[1]} can't prove`));

    const old = await daemonOf020(ports[0], key);

    const peer = await old.greeted();
    await popupShows(firefox, connectedOn(ports[0]));
    const session = { id: "s-000001", app: "Test App" };
    expect(await peer.call(ExtensionMethods.tabList, { session })).toMatchObject({ tabs: expect.any(Array) });
  }, 90_000);
});

describe("two programs answer an extension that is not paired", () => {
  /** The Daemon on the second port, and the popup's word that the user has to choose. */
  async function twoAnswer(app: App, firefox: Firefox, ports: Ports): Promise<void> {
    await popupShows(firefox, new RegExp(`More than one program answers as the QuickBrownFox Daemon: on ports ${ports[0]} and ${ports[1]}\\.`));
    const { text } = await app.browser("status");
    expect(text).toContain(`${ports[1]}`);
  }

  /** The user saves the port the App named, and pairs there. */
  async function chooseAndPair(app: App, firefox: Firefox, port: number): Promise<void> {
    await savePort(firefox, port, connectedOn(port));
    await pairThroughPopup(app, firefox);
  }

  it("finds the Daemon past a program that answers as it does and then hangs up", async () => {
    const { harness, ports } = await startWithList();
    await program(ports[0], (ws) => {
      ws.once("message", () => {
        ws.send(JSON.stringify({ type: "welcome", nonce: randomHex(16), paired: false }));
        setTimeout(() => ws.close(), 200);
      });
    });
    const app = await harness.connectApp("Test App");
    const firefox = await harness.launchFirefox();

    await popupShows(firefox, connectedOn(ports[1]));
    // The one on the first port may or may not be there when the others are asked: what counts is that the App gets a code.
    expect(await pairingCode(app)).toMatch(/^\d{6}$/);
  });

  it("keeps the code from a program that answers in the Daemon's place, until the user names the port", async () => {
    const { harness, ports } = await startWithList();
    const program = await impostor(ports[0], { paired: false });
    const app = await harness.connectApp("Test App");
    const firefox = await harness.launchFirefox();
    await twoAnswer(app, firefox, ports);

    const popup = await firefox.openPopup();
    await popup.fill("Pairing code", "123456");
    await popup.click("Pair");
    await popup.waitForText(/The code was not sent/);
    await chooseAndPair(app, firefox, ports[1]);

    expect(program.heard).toEqual([]);
    expect((await app.browser("status")).isError).toBe(false);
  }, 90_000);

  it("keeps the code from such a program, also when another one holds up the look at the Daemon's port", async () => {
    const { harness, ports } = await startWithList();
    const program = await impostor(ports[0], { paired: false });
    await silentProgram(ports[1]);
    await harness.connectApp("Test App");
    const firefox = await harness.launchFirefox();

    const popup = await firefox.openPopup();
    await popup.waitForText(connectedOn(ports[0]));
    await popup.fill("Pairing code", "123456");
    await popup.click("Pair");

    await popup.waitForText(new RegExp(`on ports ${ports[0]} and ${ports[2]}\\.[^]*The code was not sent`));
    expect(program.heard).toEqual([]);
  }, 90_000);

  it("keeps the code from a program that passes messages on, at the moment the user types it", async () => {
    const { harness, ports } = await startWithList();
    const between = await goBetween(ports[0], ports[1]);
    const app = await harness.connectApp("Test App");
    const firefox = await harness.launchFirefox();
    const code = await pairingCode(app);

    const popup = await firefox.openPopup();
    await popup.waitForText(connectedOn(ports[0]));
    await popup.fill("Pairing code", code);
    await popup.click("Pair");
    await popup.waitForText(/The code was not sent/);
    await chooseAndPair(app, firefox, ports[1]);

    expect(between.read.join("\n")).not.toMatch(/"type":"(pair|paired)"/);
  }, 90_000);
});

/** What a paired 0.2.0 Daemon does on its port: it welcomes the profile, signs, and knows no link.port. */
async function daemonOf020(port: number, key: string) {
  let resolve!: (peer: RpcPeer) => void;
  const greeted = new Promise<RpcPeer>((r) => (resolve = r));
  await program(port, (ws) => {
    ws.once("message", async (data) => {
      const hello = JSON.parse(String(data)) as Hello;
      const nonce = randomHex(16);
      const signer = await Signer.create(key, channelId(hello.nonce, nonce), "daemon");
      const signed = new SignedChannel(signer, (text) => ws.send(text), (message) => peer.receive(message), () => ws.close());
      const peer = new RpcPeer((message) => signed.send(message), { "link.unpair": () => ({}) });
      ws.on("message", (later) => signed.receive(JSON.parse(String(later))));
      ws.send(JSON.stringify({ type: "welcome", nonce, paired: true }));
      resolve(peer);
    });
  });
  return { greeted: () => greeted };
}
