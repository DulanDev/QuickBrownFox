import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { isProcessAlive, pairThroughPopup, startHarness, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe("the browser tool reaches Firefox", () => {
  it("reports a clear error when the extension is not connected", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    const reply = await app.browser("status");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/extension not connected/i);
    expect(reply.text).toMatch(/npx @dulanh\/quickbrownfox doctor/);
  });

  it("starts the Daemon on first use and records it in daemon.json in the QuickBrownFox home", async () => {
    harness = await startHarness();
    await harness.connectApp("Test App");

    const info = await harness.daemonInfo();

    expect(info).toMatchObject({
      port: expect.any(Number),
      pid: expect.any(Number),
      version: expect.any(String),
      token: expect.any(String),
      extensionPort: harness.extensionPort,
    });
    expect(info.token.length).toBeGreaterThanOrEqual(32);
    expect(isProcessAlive(info.pid)).toBe(true);
  });

  it("lets a second App reuse the running Daemon", async () => {
    harness = await startHarness();
    const first = await harness.connectApp("First App");
    const { pid } = await harness.daemonInfo();

    const second = await harness.connectApp("Second App");

    expect((await harness.daemonInfo()).pid).toBe(pid);
    expect((await first.browser("status")).text).toMatch(/extension not connected/i);
    expect((await second.browser("status")).text).toMatch(/extension not connected/i);
  });

  it("keeps the Daemon running after the App that started it quits", async () => {
    harness = await startHarness();
    const first = await harness.connectApp("First App");
    const { pid } = await harness.daemonInfo();
    await first.close();

    const second = await harness.connectApp("Second App");

    expect((await harness.daemonInfo()).pid).toBe(pid);
    expect((await second.browser("status")).text).toMatch(/extension not connected/i);
  });

  it("quits when the App closes its stdin, even after a call opened its link to the Daemon", async () => {
    harness = await startHarness();
    const cli = fileURLToPath(new URL("../packages/daemon/dist/cli.js", import.meta.url));
    const forwarder = spawn(process.execPath, [cli], {
      env: { ...process.env, QUICKBROWNFOX_HOME: harness.home, QUICKBROWNFOX_PORT: String(harness.extensionPort) },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const send = (message: object) => forwarder.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    try {
      send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Raw App", version: "1.0.0" } } });
      await once(forwarder.stdout, "data");
      send({ method: "notifications/initialized" });
      send({ id: 2, method: "tools/call", params: { name: "browser", arguments: { commands: "help" } } });
      await once(forwarder.stdout, "data");

      const exited = once(forwarder, "exit").then(() => true);
      forwarder.stdin.end();

      expect(await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), 1_000))])).toBe(true);
    } finally {
      forwarder.kill("SIGKILL");
    }
  });

  it("reports the extension connected, after it retried while the Daemon was down", async () => {
    harness = await startHarness();
    // Firefox first: the extension finds no Daemon and keeps retrying.
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, firefox);

    const reply = await app.waitForBrowser("status", (r) => !r.isError);

    expect(reply.text).toMatch(/^✓ status\nextension connected/i);
  });
});
