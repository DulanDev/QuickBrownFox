import { channelId, randomHex, Signer, CLOSE_BAD_SIGNATURE } from "@quickbrownfox/protocol";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { isProcessAlive, pairingCode, pairThroughPopup, startHarness, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const connected = (r: { isError: boolean; text: string }) => !r.isError && /^✓ status\nextension connected/i.test(r.text);
const otherCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

describe("Pairing", () => {
  it("fails an unpaired call with a code and tells the agent to have the user type it into the popup", async () => {
    harness = await startHarness();
    await harness.launchFirefox();
    const app = await harness.connectApp("Test App");

    const reply = await app.waitForBrowser("status", (r) => /not paired/i.test(r.text));

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/\b\d{6}\b/);
    expect(reply.text).toMatch(/Ask the user to click the QuickBrownFox button/);
    expect(reply.text).toMatch(/in its popup/);
    // The same code until it is used or expires, so the user never sees two.
    const again = await app.browser("status");
    expect(again.text).toContain(/\b(\d{6})\b/.exec(reply.text)![1]);
  });

  it("shows the connection and Pairing state in the popup", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const popup = await firefox.openPopup();
    await popup.waitForText(/Not connected\. Waiting for the QuickBrownFox Daemon/);

    // An App starts the Daemon; the open popup follows the extension's state.
    const app = await harness.connectApp("Test App");
    await pairingCode(app);
    const text = await popup.waitForText(/Connected to the QuickBrownFox Daemon/);
    expect(text).toMatch(/Not paired/);
    expect(text).toMatch(/Pairing code/);
  });

  it("pairs when the user types the code into the popup, and then calls go through", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");

    await pairThroughPopup(app, firefox);

    expect(connected(await app.browser("status"))).toBe(true);
    const popup = await firefox.openPopup();
    const text = await popup.waitForText(/Paired\. AI apps/);
    expect(text).toMatch(/Connected to the QuickBrownFox Daemon/);
    expect(text).not.toMatch(/Pairing code/);
  });

  it("rejects a wrong code in the popup and stays unpaired", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    const code = await pairingCode(app);

    const popup = await firefox.openPopup();
    await popup.fill("Pairing code", otherCode(code));
    await popup.click("Pair");

    await popup.waitForText(/That code is not right/);
    expect((await app.browser("status")).text).toMatch(/not paired/i);
    await firefox.answerDataPrompt(true);
    // The right code still works after a wrong one.
    const again = await firefox.openPopup();
    await again.fill("Pairing code", code);
    await again.click("Pair");
    await again.waitForText(/Paired\. AI apps/);
    expect(connected(await app.browser("status"))).toBe(true);
  });

  it("un-pairs from the popup: the Daemon forgets the key and asks for a new code", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, firefox);
    expect(existsSync(join(harness.home, "pairing.json"))).toBe(true);

    const popup = await firefox.openPopup();
    await popup.click("Un-pair");

    await popup.waitForText(/Not paired/);
    expect(existsSync(join(harness.home, "pairing.json"))).toBe(false);
    const reply = await app.waitForBrowser("status", (r) => /not paired/i.test(r.text));
    expect(reply.text).toMatch(/\b\d{6}\b/);
  });

  it("stays paired when the Daemon restarts", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, firefox);
    const { pid } = await harness.daemonInfo();

    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid)).toBe(false);

    // The App's next call starts a new Daemon, and the extension reconnects to it.
    const reply = await app.waitForBrowser("status", connected);
    expect(reply.text).toMatch(/^✓ status\nextension connected/i);
    expect((await harness.daemonInfo()).pid).not.toBe(pid);
  });

  it("stays paired when Firefox restarts", async () => {
    harness = await startHarness();
    const profileDir = await harness.tempDir("qbf-profile-");
    const app = await harness.connectApp("Test App");
    const first = await harness.launchFirefox({ profileDir });
    await pairThroughPopup(app, first);

    await first.exit();
    await harness.launchFirefox({ profileDir });

    const reply = await app.waitForBrowser("status", (r) => connected(r) || /not paired/i.test(r.text));
    expect(reply.text).toMatch(/^✓ status\nextension connected/i);
  });

  it("refuses a second Firefox profile, and its popup says another profile is connected", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const first = await harness.launchFirefox();
    await pairThroughPopup(app, first);

    const second = await harness.launchFirefox();
    const popup = await second.openPopup();

    await popup.waitForText(/Another Firefox profile is connected to QuickBrownFox/);
    expect(await popup.text()).not.toMatch(/Pairing code/);
    expect(connected(await app.browser("status"))).toBe(true);
  });

  it("refuses unsigned and wrongly signed messages once paired", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, firefox);
    const { key } = JSON.parse(await readFile(join(harness.home, "pairing.json"), "utf8")) as { key: string };

    // Replace the Daemon with an impostor on the extension port: one that knows the key,
    // so it can show that a correctly signed message is answered.
    await app.close();
    const { pid } = await harness.daemonInfo();
    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid)).toBe(false);
    const impostor = await listen(harness.extensionPort);
    try {
      // A correctly signed call is answered, signed.
      let link = await impostor.accept(key);
      link.send(await link.signer.seal({ id: 1, method: "extension.ping", params: {} }));
      const answer = await link.signer.open(await link.next());
      expect(answer).toMatchObject({ id: 1, result: { extensionVersion: expect.any(String) } });

      // An unsigned call is refused: no answer, and the extension drops the link.
      link.send({ id: 2, method: "extension.ping", params: {} });
      expect(await link.outcome()).toEqual({ closed: CLOSE_BAD_SIGNATURE, answered: false });

      // A call signed with another key is refused the same way, on the next connection.
      link = await impostor.accept(key);
      const wrongSigner = await Signer.create(randomHex(32), link.channel, "daemon");
      link.send(await wrongSigner.seal({ id: 1, method: "extension.ping", params: {} }));
      expect(await link.outcome()).toEqual({ closed: CLOSE_BAD_SIGNATURE, answered: false });
    } finally {
      await impostor.close();
    }
  });

  it("the Daemon refuses unsigned messages from the extension, and an unsigned hello cannot un-pair it", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, firefox);
    const pairingFile = join(harness.home, "pairing.json");
    const { profileId, key } = JSON.parse(await readFile(pairingFile, "utf8")) as { profileId: string; key: string };
    await firefox.exit();

    // A local program that knows the profile id but not the key claims to have un-paired.
    const keyless = await extensionImpostor(harness.extensionPort, profileId, false);
    expect(keyless.welcome).toMatchObject({ type: "welcome", paired: false });
    keyless.ws.close();
    expect(existsSync(pairingFile)).toBe(true);

    // With the key, signed calls are answered; one unsigned message ends the link.
    const link = await extensionImpostor(harness.extensionPort, profileId, true);
    expect(link.welcome).toMatchObject({ type: "welcome", paired: true });
    const signer = await Signer.create(key, channelId(link.nonce, link.welcome.nonce), "extension");
    link.ws.send(JSON.stringify(await signer.seal({ id: 1, method: "no.such.method", params: {} })));
    expect(await signer.open(await link.next())).toMatchObject({ id: 1, error: { code: "UNKNOWN_METHOD" } });
    link.ws.send(JSON.stringify({ id: 2, method: "link.unpair", params: {} }));
    expect(await link.closed).toBe(CLOSE_BAD_SIGNATURE);
    expect(existsSync(pairingFile)).toBe(true);
  });
});

interface ImpostorLink {
  signer: Signer;
  channel: string;
  send(message: unknown): void;
  next(): Promise<unknown>;
  /** How the link ended: the close code, and whether anything was answered first. */
  outcome(): Promise<{ closed: number; answered: boolean }>;
}

/** A stand-in Daemon on the extension port that greets a paired extension. */
async function listen(port: number) {
  let server: WebSocketServer | undefined;
  for (let tries = 0; !server; tries++) {
    try {
      server = await new Promise<WebSocketServer>((resolve, reject) => {
        const s = new WebSocketServer({ host: "127.0.0.1", port });
        s.once("listening", () => resolve(s));
        s.once("error", reject);
      });
    } catch (error) {
      if (tries > 50) throw error;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const sockets: WebSocket[] = [];
  const waiting: ((ws: WebSocket) => void)[] = [];
  server.on("connection", (ws) => {
    const resolve = waiting.shift();
    if (resolve) resolve(ws);
    else sockets.push(ws);
  });
  return {
    async accept(key: string): Promise<ImpostorLink> {
      const ws = sockets.shift() ?? (await new Promise<WebSocket>((resolve) => waiting.push(resolve)));
      const messages: unknown[] = [];
      const listeners: (() => void)[] = [];
      let closedWith: number | undefined;
      ws.on("message", (data) => {
        messages.push(JSON.parse(String(data)));
        listeners.splice(0).forEach((l) => l());
      });
      ws.on("close", (code) => {
        closedWith = code;
        listeners.splice(0).forEach((l) => l());
      });
      const nextRaw = async () => {
        while (messages.length === 0) {
          if (closedWith !== undefined) throw new Error(`link closed (${closedWith})`);
          await new Promise<void>((resolve) => listeners.push(resolve));
        }
        return messages.shift();
      };
      const hello = (await nextRaw()) as { type: string; nonce: string; hasKey: boolean };
      expect(hello).toMatchObject({ type: "hello", hasKey: true });
      const nonce = randomHex(16);
      const channel = channelId(hello.nonce, nonce);
      ws.send(JSON.stringify({ type: "welcome", nonce, paired: true }));
      return {
        signer: await Signer.create(key, channel, "daemon"),
        channel,
        send: (message) => ws.send(JSON.stringify(message)),
        next: nextRaw,
        async outcome() {
          const deadline = Date.now() + 5_000;
          while (closedWith === undefined && Date.now() < deadline) {
            await new Promise<void>((resolve) => {
              listeners.push(resolve);
              setTimeout(resolve, 100);
            });
          }
          return { closed: closedWith ?? -1, answered: messages.length > 0 };
        },
      };
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const ws of server!.clients) ws.terminate();
        server!.close(() => resolve());
      }),
  };
}

/** A stand-in extension that greets the Daemon, retrying while the old connection is still held. */
async function extensionImpostor(port: number, profileId: string, hasKey: boolean) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: "moz-extension://impostor" });
    const messages: unknown[] = [];
    const listeners: (() => void)[] = [];
    const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
    ws.on("message", (data) => {
      messages.push(JSON.parse(String(data)));
      listeners.splice(0).forEach((l) => l());
    });
    const next = async () => {
      while (messages.length === 0) {
        await Promise.race([new Promise<void>((resolve) => listeners.push(resolve)), closed.then(() => {
          throw new Error("link closed");
        })]);
      }
      return messages.shift();
    };
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const nonce = randomHex(16);
    ws.send(JSON.stringify({ type: "hello", profileId, nonce, hasKey }));
    const welcome = (await next()) as { type: string; nonce: string; paired: boolean };
    if (welcome.type === "welcome") return { ws, nonce, welcome, next, closed };
    ws.close();
    if (Date.now() > deadline) throw new Error(`the Daemon kept refusing: ${JSON.stringify(welcome)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}
