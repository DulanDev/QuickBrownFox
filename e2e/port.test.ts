import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  allowSharingAgain,
  freePort,
  pairThroughPopup,
  startHarness,
  type Firefox,
  type Harness,
} from "./harness.ts";

let harness: Harness | undefined;
let otherProgram: Server | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
  otherProgram?.close();
  otherProgram = undefined;
});

/** Another program, not QuickBrownFox, that listens on `port`. */
async function holdPort(port: number): Promise<void> {
  const server = (otherProgram = createServer((socket) => socket.destroy()));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
}

/** Connect to the port as the extension does, trying again until something listens there. */
async function connectAsExtension(port: number): Promise<WebSocket> {
  for (;;) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: "moz-extension://test" });
    const opened = await Promise.race([once(ws, "open").then(() => true), once(ws, "error").then(() => false)]).catch(() => false);
    if (opened) return ws;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("the extension connects while the Daemon is still starting", () => {
  it("gets an answer, however early it connects", async () => {
    harness = await startHarness();
    // A named pipe in place of the Pairing file: the Daemon can't finish starting until the test writes to it.
    const pairing = join(harness.home, "pairing.json");
    execFileSync("mkfifo", [pairing]);
    const app = harness.connectApp("Test App");

    const connecting = connectAsExtension(harness.extensionPort);
    await Promise.race([connecting, new Promise((resolve) => setTimeout(resolve, 2_000))]);
    await writeFile(pairing, "{}");
    // The Daemon looks at the file again when an extension connects, and would wait on the pipe once more.
    await rm(pairing);
    const extension = await connecting;
    try {
      extension.send(JSON.stringify({ type: "hello", profileId: "test-profile", nonce: "00".repeat(16), hasKey: false }));

      const answer = await Promise.race([
        once(extension, "message").then(([data]) => JSON.parse(String(data)) as unknown),
        new Promise((resolve) => setTimeout(() => resolve("no answer"), 3_000)),
      ]);
      expect(answer).toMatchObject({ type: "welcome" });
    } finally {
      extension.terminate();
      await app.catch(() => {});
    }
  });
});

describe("the Daemon's port is in use by another program", () => {
  it("tells the App which port, and both places to change it, without waiting for a timeout", async () => {
    harness = await startHarness();
    await holdPort(harness.extensionPort);

    const started = Date.now();
    const error = await harness.connectApp("Test App").then(
      () => undefined,
      (e: Error) => e,
    );

    expect(error?.message).toContain(`port ${harness.extensionPort} is already in use`);
    expect(error?.message).toMatch(/QUICKBROWNFOX_PORT in this App's MCP config/);
    expect(error?.message).toMatch(/same port in the QuickBrownFox popup/);
    expect(error?.message).toMatch(/npx @dulanh\/quickbrownfox doctor/);
    expect(Date.now() - started).toBeLessThan(9_000);
  });

  it("waits for an old Daemon that still holds the port while it stops, instead of blaming another program", async () => {
    harness = await startHarness();
    // Stands in for an old Daemon that takes no more Apps, and leaves the port a little later.
    const old = spawn(
      process.execPath,
      ["-e", 'require("net").createServer().listen(+process.argv[1], "127.0.0.1", () => console.log("up"))', String(harness.extensionPort)],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await once(old.stdout, "data");
      const info = { port: await freePort(), pid: old.pid, version: "0.0.1", token: "old", extensionPort: harness.extensionPort };
      const record = (draining: boolean) => writeFile(join(harness!.home, "daemon.json"), JSON.stringify({ ...info, draining }));
      await record(false);

      const connecting = harness.connectApp("Test App");
      // It says that it is stopping only once the forwarder has looked.
      setTimeout(() => void record(true), 1_000);
      setTimeout(() => old.kill(), 6_000);

      expect((await (await connecting).browser("help")).isError).toBe(false);
    } finally {
      old.kill();
    }
  });
});

/** Save `port` in the popup, as the user does, and return what the popup then shows once it matches `shows`. */
async function savePort(firefox: Firefox, port: string, shows: RegExp): Promise<string> {
  const popup = await firefox.openPopup();
  await popup.fill("Port", port);
  await popup.click("Save port");
  return popup.waitForText(shows);
}

const connectedOn = (port: number) => new RegExp(`Connected to the QuickBrownFox Daemon on port ${port}\\.`);
const waitingOn = (port: number) => new RegExp(`Waiting for the QuickBrownFox Daemon on port ${port}\\.`);
const reachesFirefox = (r: { isError: boolean }) => !r.isError;

describe("the Daemon port in the popup", () => {
  it("moves the link to the port the user saves, pairs there, and keeps it when Firefox restarts", async () => {
    harness = await startHarness();
    const port = await freePort();
    const app = await harness.connectApp("Test App", port);
    const profileDir = await harness.tempDir("qbf-profile-");
    const first = await harness.launchFirefox({ profileDir });
    await (await first.openPopup()).waitForText(waitingOn(harness.extensionPort));

    await savePort(first, String(port), connectedOn(port));
    await pairThroughPopup(app, first);
    expect((await app.browser("status")).isError).toBe(false);

    await first.exit();
    const second = await harness.launchFirefox({ profileDir });
    await (await second.openPopup()).waitForText(connectedOn(port));
    await allowSharingAgain(second);
    await app.waitForBrowser("status", reachesFirefox);
  });

  it("leaves a working link for another port at once, and goes back to the default ports on reset", async () => {
    harness = await startHarness();
    const port = await freePort();
    const app = await harness.connectApp("Test App");
    const firefox = await harness.launchFirefox();
    await pairThroughPopup(app, firefox);

    const moved = await savePort(firefox, String(port), waitingOn(port));
    expect(moved).not.toMatch(/Connected to/);
    expect((await app.browser("status")).text).toMatch(/extension not connected/i);

    const popup = await firefox.openPopup();
    await popup.click("Use default ports");
    const back = await popup.waitForText(connectedOn(harness.extensionPort));
    expect(back).toMatch(/^Paired\. AI apps/m);
    expect(back).not.toMatch(/Use default ports/);
    expect((await app.browser("status")).isError).toBe(false);
  });

  it("refuses an invalid port with a reason, and keeps the old one in use", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    const firefox = await harness.launchFirefox();
    await pairThroughPopup(app, firefox);

    for (const invalid of ["80", "65536", "port"]) {
      const text = await savePort(firefox, invalid, /The port must be a whole number from 1024 to 65535\./);
      expect(text).toMatch(connectedOn(harness.extensionPort));
    }
    expect((await app.browser("status")).isError).toBe(false);
  });
});

describe("a web page asks the Daemon's port", () => {
  it("can read nothing of the answer", async () => {
    harness = await startHarness();
    await harness.connectApp("Test App");
    const firefox = await harness.launchFirefox();

    await firefox.openTab(harness.siteUrl("qbf.test", `/ask-port.html?${harness.extensionPort}`));

    const title = async () => (await firefox.tabs()).find((tab) => tab.url.includes("/ask-port.html"))?.title;
    await expect.poll(title, { timeout: 10_000 }).toBe("fetch: TypeError; no-cors: opaque 0, 0 headers, 0 characters; WebSocket: closed 1006, no reason");
  });

  it("is not told that this is QuickBrownFox", async () => {
    harness = await startHarness();
    await harness.connectApp("Test App");
    const { version } = await harness.daemonInfo();
    const origin = "https://example.com";

    for (const path of ["/", "/json/version", "/0123456789abcdef"]) {
      const answer = await fetch(`http://127.0.0.1:${harness.extensionPort}${path}`, { headers: { origin } });
      const headers = [...answer.headers].map(([name, value]) => `${name}: ${value}`).join("\n");
      const all = `${answer.status} ${answer.statusText}\n${headers}\n${await answer.text()}`;

      expect(headers).not.toMatch(/access-control-/i);
      expect(all).not.toMatch(/quick|fox|qbf|daemon/i);
      expect(all).not.toContain(version);
    }
    const ws = new WebSocket(`ws://127.0.0.1:${harness.extensionPort}`, { origin });
    const [error] = (await once(ws, "error")) as [Error];
    expect(error.message).toMatch(/401/);
  });
});
