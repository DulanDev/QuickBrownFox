import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe("several steps per call", () => {
  it("runs the lines in order, one ✓ line per step", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, firefox);

    const reply = await app.browser("status\nhelp status\nstatus");

    expect(reply.isError).toBe(false);
    const steps = reply.text.split("\n").filter((line) => line.startsWith("✓ "));
    expect(steps).toEqual(["✓ status", "✓ help status", "✓ status"]);
  });

  it("stops at a step that fails in the middle and names it", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    // No Firefox, so `status` fails at run time.
    const reply = await app.browser("help status\nstatus\nhelp");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^✓ help status\nUsage: status\n/);
    expect(reply.text).toMatch(/✗ step 2 of 3 failed: status\nextension not connected/);
    expect(reply.text).toMatch(/1 later step did not run\.$/);
    expect(reply.text).not.toMatch(/✓ help\n/);
  });

  it("runs nothing when a line is malformed, and points at help", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    const reply = await app.browser("help\nteleport home");

    expect(reply.isError).toBe(true);
    expect(reply.text).toBe(
      '✗ line 2 of 2 is malformed: teleport\nunknown command "teleport". Run `help` for the list of commands.\nNo steps ran.',
    );
  });

  it("lists the commands with help", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    const reply = await app.browser("help");

    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/^ {2}status +\S/m);
    expect(reply.text).toMatch(/^ {2}help +\S/m);
  });
});
