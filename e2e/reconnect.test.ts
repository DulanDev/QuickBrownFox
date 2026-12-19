import { once } from "node:events";
import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { startHarness, type Harness } from "./harness.ts";

let harness: Harness | undefined;
let standIn: { close(): unknown } | undefined;
let silent: WebSocket | undefined;
afterEach(async () => {
  silent?.terminate();
  silent = undefined;
  standIn?.close();
  standIn = undefined;
  await harness?.close();
  harness = undefined;
});

/** How long the extension may take to find a Daemon that has just started: its own retries are 5 seconds apart at most. */
const LINK_WITHIN_MS = 6_000;
/** The Daemon's answer once the extension has reached it, in a Firefox that was never paired. */
const reached = (r: { text: string }) => /not paired/i.test(r.text);

describe("the extension looks for a Daemon that is not running", () => {
  it("finds it soon after it starts, however many attempts failed before", async () => {
    harness = await startHarness();
    // In place of a port where nothing listens: it fails every attempt too, and shows when one was made.
    let attempts = 0;
    const server = (standIn = createServer((socket) => {
      attempts++;
      socket.destroy();
    }));
    server.listen(harness.extensionPort, "127.0.0.1");
    await once(server, "listening");
    await harness.launchFirefox();

    // After this many, Firefox would hold back the next attempt to the same address for 11 to 23 seconds.
    await expect.poll(() => attempts, { timeout: 60_000, interval: 50 }).toBeGreaterThanOrEqual(11);
    await new Promise((resolve) => server.close(resolve));
    const app = await harness.connectApp("Test App");

    await app.waitForBrowser("status", reached, LINK_WITHIN_MS);
  }, 120_000);
});

describe("the extension reaches a Daemon that never answers", () => {
  it("gives up on it after a few seconds, and tries again at once", async () => {
    harness = await startHarness();
    // Attempts fail at first, so that the extension's own retries are far apart by the time it gets no answer.
    let attempts = 0;
    const server = (standIn = new WebSocketServer({
      port: harness.extensionPort,
      host: "127.0.0.1",
      verifyClient: () => ++attempts > 5,
    }));
    await once(server, "listening");
    const greeted = once(server, "connection").then(async ([ws]: WebSocket[]) => {
      silent = ws;
      await once(ws!, "message");
      // It reads nothing more, so it won't answer the extension's goodbye either.
      ws!.pause();
    });
    await harness.launchFirefox();
    await greeted;
    // The port is free for a Daemon, but the extension still holds its connection to the one that is silent.
    server.close();

    const app = await harness.connectApp("Test App");
    expect(silent!.readyState).toBe(silent!.OPEN);

    await app.waitForBrowser("status", reached, LINK_WITHIN_MS);
  });
});
