import { channelId, randomHex, Signer, CLOSE_BAD_SIGNATURE } from "@quickbrownfox/protocol";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { isProcessAlive, pairingCode, pairThroughPopup, startHarness, type App, type Harness } from "./harness.ts";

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

  it("lets a reinstalled extension pair again: agent and popup say that the code replaces the old Pairing", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, firefox);

    await firefox.reinstallExtension();

    const reply = await app.waitForBrowser("status", (r) => /another Firefox profile is paired/i.test(r.text));
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/type the code \d{6} in its popup/);
    expect(reply.text).toMatch(/replaces the other profile's Pairing/);
    expect(reply.text).not.toMatch(/not connected\. Ask the user to open Firefox with/);
    const popup = await firefox.openPopup();
    expect(await popup.waitForText(/Another Firefox profile is paired with QuickBrownFox/)).toMatch(/replaces that Pairing/);

    await pairThroughPopup(app, firefox);

    expect(connected(await app.browser("status"))).toBe(true);
    expect(await (await firefox.openPopup()).text()).not.toMatch(/Another Firefox profile/);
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

  it("moves the Pairing to another profile by code, and the old profile's popup says so and can move it back", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const profileDir = await harness.tempDir("qbf-profile-");
    const old = await harness.launchFirefox({ profileDir });
    await pairThroughPopup(app, old);
    await old.exit();

    const other = await harness.launchFirefox();
    await pairThroughPopup(app, other);
    expect(connected(await app.browser("status"))).toBe(true);

    const back = await harness.launchFirefox({ profileDir });
    const refused = await (await back.openPopup()).waitForText(/paired with QuickBrownFox in place of this one/);
    expect(refused).not.toMatch(/^Paired/m);
    expect(refused).not.toMatch(/Pairing code/);
    expect(connected(await app.browser("status"))).toBe(true);

    await other.exit();
    await pairingCode(app);
    const text = await (await back.openPopup()).waitForText(/Pairing code/);
    expect(text).toMatch(/Another Firefox profile was paired with QuickBrownFox in place of this one/);
    expect(text).toMatch(/replaces that Pairing/);
    await pairThroughPopup(app, back);
    expect(connected(await app.browser("status"))).toBe(true);
  }, 120_000);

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
    const keyless = await standInExtension(harness.extensionPort, profileId, false);
    expect(keyless.welcome).toMatchObject({ type: "welcome", paired: false });
    keyless.ws.close();
    expect(existsSync(pairingFile)).toBe(true);

    // With the key, signed calls are answered; one unsigned message ends the link.
    const link = await standInExtension(harness.extensionPort, profileId, true);
    expect(link.welcome).toMatchObject({ type: "welcome", paired: true });
    const signer = await Signer.create(key, channelId(link.nonce, link.welcome.nonce), "extension");
    // The Daemon first has it prove that it holds the key, by a call it must sign an answer to.
    const call = (await signer.open(await link.next())) as { id: number };
    link.send(await signer.seal({ id: call.id, result: {} }));
    link.send(await signer.seal({ id: 1, method: "no.such.method", params: {} }));
    expect(await signer.open(await link.next())).toMatchObject({ id: 1, error: { code: "UNKNOWN_METHOD" } });
    link.ws.send(JSON.stringify({ id: 2, method: "link.unpair", params: {} }));
    expect(await link.closed).toBe(CLOSE_BAD_SIGNATURE);
    expect(existsSync(pairingFile)).toBe(true);
  });
});

describe("Pairing in place of a Firefox profile that is gone", () => {
  const OLD = "old-profile";
  const NEW = "new-profile";

  it("forgets the old Pairing as soon as pairing.json is deleted, without a Daemon restart", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const old = await standInExtension(harness.extensionPort, OLD, false);
    await pairStandIn(app, old);
    await leave(app, old);

    await rm(join(harness.home, "pairing.json"));
    const fresh = await standInExtension(harness.extensionPort, NEW, false);

    expect((await app.browser("status")).text).not.toMatch(/another Firefox profile/i);
    await pairStandIn(app, fresh);
    expect(JSON.parse(await readFile(join(harness.home, "pairing.json"), "utf8"))).toMatchObject({ profileId: NEW });
  });

  it("gives the link back to the paired profile when it returns, but not to one that only claims to be it", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const old = await standInExtension(harness.extensionPort, OLD, false);
    const key = await pairStandIn(app, old);
    await leave(app, old);
    const fresh = await standInExtension(harness.extensionPort, NEW, false);
    expect(fresh.welcome).toMatchObject({ paired: false, replaces: true });

    // Knows the paired profile's id, not its key: it is let in to prove itself, and gets nothing.
    const claimant = await standInExtension(harness.extensionPort, OLD, true);
    expect((await app.browser("status")).text).toMatch(/type the code \d{6}/);
    claimant.send(await (await Signer.create(randomHex(32), channelOf(claimant), "extension")).seal({ id: 1, result: {} }));
    expect(await claimant.closed).toBe(CLOSE_BAD_SIGNATURE);
    expect(fresh.ws.readyState).toBe(WebSocket.OPEN);
    expect((await app.browser("status")).text).toMatch(/type the code \d{6}/);

    const back = await standInExtension(harness.extensionPort, OLD, true);
    void answerCalls(back, key);

    await fresh.closed;
    await app.waitForBrowser("status", connected);
    // And the new profile can no longer take over.
    const refused = await greetDaemon(harness.extensionPort, NEW, false);
    expect(refused.answer).toMatchObject({ type: "refused", reason: expect.stringMatching(/Another Firefox profile is connected/) });
  });

  it("sends no agent's call to a profile that has not proved it is the paired one", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const old = await standInExtension(harness.extensionPort, OLD, false);
    const key = await pairStandIn(app, old);
    await leave(app, old);

    const claimant = await standInExtension(harness.extensionPort, OLD, true);
    expect((await app.browser("goto https://example.com/private")).text).toMatch(/extension not connected/);

    // It does not hold up the real one either.
    const back = await standInExtension(harness.extensionPort, OLD, true);
    void answerCalls(back, key);
    await app.waitForBrowser("status", connected);
    const sent: unknown[] = [];
    claimant.ws.close();
    for (;;) {
      const message = await claimant.next().catch(() => undefined);
      if (message === undefined) break;
      sent.push(message);
    }
    expect(JSON.stringify(sent)).not.toMatch(/example\.com/);
  });

  it("makes the old key useless once a code replaced the Pairing, and tells the old profile", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const old = await standInExtension(harness.extensionPort, OLD, false);
    const oldKey = await pairStandIn(app, old);
    await leave(app, old);
    const fresh = await standInExtension(harness.extensionPort, NEW, false);
    const newKey = await pairStandIn(app, fresh);
    expect(newKey).not.toBe(oldKey);

    const refused = await greetDaemon(harness.extensionPort, OLD, true);
    expect(refused.answer).toMatchObject({
      type: "refused",
      reason: expect.stringMatching(/paired with QuickBrownFox in place of this one/),
    });
    fresh.ws.close();

    // The old key signs for neither profile.
    const asItself = await standInExtension(harness.extensionPort, OLD, true);
    expect(asItself.welcome).toMatchObject({ paired: false, replaces: true });
    asItself.ws.close();
    const asNew = await standInExtension(harness.extensionPort, NEW, true);
    asNew.send(await (await Signer.create(oldKey, channelOf(asNew), "extension")).seal({ id: 1, result: {} }));
    expect(await asNew.closed).toBe(CLOSE_BAD_SIGNATURE);

    const back = await standInExtension(harness.extensionPort, NEW, true);
    void answerCalls(back, newKey);
    await app.waitForBrowser("status", connected);
  });

  it("tells agents how to recover when the paired profile holds another key than the Daemon", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const old = await standInExtension(harness.extensionPort, OLD, false);
    await pairStandIn(app, old);
    await leave(app, old);

    // It never got the new key, as when the link drops during Pairing: it refuses the Daemon's first message.
    const stuck = await standInExtension(harness.extensionPort, OLD, true);
    await stuck.next();
    stuck.ws.close(CLOSE_BAD_SIGNATURE);

    const reply = await app.waitForBrowser("status", (r) => /different Pairing key/.test(r.text));
    expect(reply.text).toMatch(/click Un-pair in the QuickBrownFox popup/);
    expect(reply.text).not.toMatch(/extension not connected/);
  });

  it("limits wrong codes as for a first Pairing, and they leave the old Pairing as it was", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const old = await standInExtension(harness.extensionPort, OLD, false);
    const key = await pairStandIn(app, old);
    await leave(app, old);
    const fresh = await standInExtension(harness.extensionPort, NEW, false);

    // Before an App asks for a code, there is none to guess.
    fresh.send({ type: "pair", code: "123456" });
    expect(await fresh.next()).toMatchObject({ type: "pair-failed", reason: expect.stringMatching(/No code is waiting/) });

    const code = await pairingCode(app);
    const reasons: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      fresh.send({ type: "pair", code: otherCode(code) });
      reasons.push(((await fresh.next()) as { reason: string }).reason);
    }
    expect(reasons[3]).toMatch(/That code is not right/);
    expect(reasons[4]).toMatch(/Too many wrong codes/);
    fresh.send({ type: "pair", code });
    expect(await fresh.next()).toMatchObject({ type: "pair-failed" });

    const back = await standInExtension(harness.extensionPort, OLD, true);
    void answerCalls(back, key);
    await app.waitForBrowser("status", connected);
  });

  it("gives agents the reason for a refusal until the extension tries again, then says not connected", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const first = await standInExtension(harness.extensionPort, OLD, false);
    const refused = await greetDaemon(harness.extensionPort, NEW, false);
    expect(refused.answer.type).toBe("refused");
    first.ws.close();
    await expect.poll(async () => (await app.browser("status")).text).not.toMatch(/type the code/);

    const reply = await app.browser("status");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/refused/);
    expect(reply.text).toContain(refused.answer.reason);
    expect(reply.text).toMatch(/Wait a few seconds, then try again/);
    expect(reply.text).not.toMatch(/extension not connected/);
    // No extension has tried lately: the reason is no longer the point.
    await app.waitForBrowser("status", (r) => /extension not connected/.test(r.text));
  });
});

describe("An extension and a Daemon of different versions", () => {
  /** A version as `package.json` has it: the build puts it into that half. */
  const versionOf = async (half: "daemon" | "extension") =>
    (JSON.parse(await readFile(new URL(`../packages/${half}/package.json`, import.meta.url), "utf8")) as { version: string }).version;

  it("shows both versions in status and, once paired, in the popup", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    const [daemon, extension] = [await versionOf("daemon"), await versionOf("extension")];
    await pairingCode(app);
    const unpaired = await (await firefox.openPopup()).waitForText(/Connected to the QuickBrownFox Daemon/);
    expect(unpaired).toContain(`Add-on version ${extension}.`);
    expect(unpaired).not.toMatch(/Daemon version/);

    await pairThroughPopup(app, firefox);

    const both = `Add-on version ${extension}, Daemon version ${daemon}.`;
    await (await firefox.openPopup()).waitForText(new RegExp(both.replaceAll(".", "\\.")));
    const { text } = await app.browser("status");
    expect(text).toContain(`QuickBrownFox ${extension}, browser`);
    expect(text).toContain(`Daemon ${daemon}`);
    expect(text).not.toMatch(/is older than/);
  });

  it("tells agents to have the 0.2.0 extension updated when it lacks a method, and runs the steps it can", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const link = await standInExtension(harness.extensionPort, "old-extension", false);
    // Nothing is signed yet, so the Daemon keeps its version to itself.
    expect(Object.keys(link.welcome).sort()).toEqual(["nonce", "paired", "replaces", "type"]);
    const key = await pairStandIn(app, link);
    const page = { tabId: 7, url: "https://example.com/", title: "Example" };
    void answerCalls(link, key, (method) => {
      if (method === "extension.ping") return { result: { extensionVersion: "0.2.0", browserVersion: "151.0" } };
      if (method === "tab.navigate") return { result: page };
      return { error: { code: "UNKNOWN_METHOD", message: `unknown method ${method}` } };
    });

    const reply = await app.browser("goto https://example.com/\nget links");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^✓ goto https:\/\/example\.com\/\nExample/);
    expect(reply.text).toMatch(/add-on in Firefox \(0\.2\.0\) is older than the Daemon.*Check for Updates/);
    expect(connected(await app.browser("status"))).toBe(true);
  });

  it("keeps working with the 0.2.0 Daemon, which neither says its version nor asks for the extension's methods", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, firefox);
    const { key } = JSON.parse(await readFile(join(harness.home, "pairing.json"), "utf8")) as { key: string };
    await app.close();
    const { pid } = await harness.daemonInfo();
    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid)).toBe(false);
    const old = await listen(harness.extensionPort, { knowsItsPort: false });
    try {
      const link = await old.accept(key);
      const call = async (id: number, method: string, params: object) => {
        link.send(await link.signer.seal({ id, method, params }));
        return link.signer.open(await link.next());
      };

      expect(await call(1, "extension.ping", {})).toMatchObject({ id: 1, result: { extensionVersion: await versionOf("extension") } });
      const session = { id: "s-000001", app: "Test App" };
      expect(await call(2, "tab.list", { session })).toMatchObject({ id: 2, result: { tabs: expect.any(Array) } });

      const text = await (await firefox.openPopup()).waitForText(/^Paired\. AI apps/m);
      // The version of the Daemon that has gone is not shown for this one.
      expect(text).toContain(`Add-on version ${await versionOf("extension")}, Daemon version unknown`);
    } finally {
      await old.close();
    }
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
async function listen(port: number, { knowsItsPort = true } = {}) {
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
      const signer = await Signer.create(key, channel, "daemon");
      ws.send(JSON.stringify({ type: "welcome", nonce, paired: true }));
      // Before it answers anything, the extension asks where the Daemon is. One of 0.2.0 doesn't know the question.
      const question = (await signer.open(await nextRaw())) as { id: number; method: string };
      expect(question.method).toBe("link.port");
      const answer = knowsItsPort ? { result: { port } } : { error: { code: "UNKNOWN_METHOD", message: "unknown method link.port" } };
      ws.send(JSON.stringify(await signer.seal({ id: question.id, ...answer })));
      return {
        signer,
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

/** Greet the Daemon once, as an extension does, and return its answer. */
async function greetDaemon(port: number, profileId: string, hasKey: boolean) {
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
  const send = (message: unknown) => ws.send(JSON.stringify(message));
  send({ type: "hello", profileId, nonce, hasKey });
  const answer = (await next()) as { type: string; nonce: string; paired: boolean; reason?: string };
  return { ws, nonce, answer, send, next, closed };
}

/** A stand-in extension that greets the Daemon, retrying while the old connection is still held. */
async function standInExtension(port: number, profileId: string, hasKey: boolean) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const link = await greetDaemon(port, profileId, hasKey);
    if (link.answer.type === "welcome") return { ...link, welcome: link.answer };
    link.ws.close();
    if (Date.now() > deadline) throw new Error(`the Daemon kept refusing: ${JSON.stringify(link.answer)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

type StandIn = Awaited<ReturnType<typeof standInExtension>>;

/** Pair a stand-in extension with the code `app` is given, and return the Pairing key. */
async function pairStandIn(app: App, link: StandIn): Promise<string> {
  link.send({ type: "pair", code: await pairingCode(app) });
  const paired = (await link.next()) as { type: string; key: string };
  expect(paired).toMatchObject({ type: "paired", key: expect.any(String) });
  return paired.key;
}

/** Leave, and wait until the Daemon knows. */
async function leave(app: App, link: StandIn): Promise<void> {
  link.ws.close();
  await app.waitForBrowser("status", (r) => /extension not connected/.test(r.text));
}

const channelOf = (link: StandIn) => channelId(link.nonce, link.welcome.nonce);

type Answer = { result: unknown } | { error: { code: string; message: string } };

/** Answer the Daemon's calls as the paired extension does, until the link closes. */
async function answerCalls(
  link: StandIn,
  key: string,
  answer: (method: string) => Answer = () => ({ result: { extensionVersion: "stand-in", browserVersion: "0" } }),
): Promise<void> {
  const signer = await Signer.create(key, channelOf(link), "extension");
  try {
    for (;;) {
      const call = (await signer.open(await link.next())) as { id: number; method: string };
      link.send(await signer.seal({ id: call.id, ...answer(call.method) }));
    }
  } catch {
    // The link closed.
  }
}
