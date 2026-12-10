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
