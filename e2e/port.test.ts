import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "./harness.ts";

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
    expect(Date.now() - started).toBeLessThan(9_000);
  });
});
