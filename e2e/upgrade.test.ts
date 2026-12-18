import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isProcessAlive, pairThroughPopup, startHarness, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** Make the running Daemon look like another version to the forwarders started from now on. */
async function pretendVersion({ home, daemonInfo }: Harness, version: string): Promise<number> {
  const info = await daemonInfo();
  await writeFile(join(home, "daemon.json"), JSON.stringify({ ...info, version }));
  return info.pid;
}

describe("updating the Daemon", () => {
  it("replaces an older Daemon when an App starts, and Apps already open move to the new one", async () => {
    harness = await startHarness();
    const open = await harness.connectApp("Open App");
    await open.browser("status");
    const oldPid = await pretendVersion(harness, "0.0.1");

    const updated = await harness.connectApp("Updated App");

    const { pid, version } = await harness.daemonInfo();
    expect(pid).not.toBe(oldPid);
    expect(version).not.toBe("0.0.1");
    expect(isProcessAlive(oldPid)).toBe(false);
    expect((await updated.browser("help")).isError).toBe(false);
    expect((await open.browser("help")).isError).toBe(false);
    expect((await harness.daemonInfo()).pid).toBe(pid);
  });

  it("starts one new Daemon when several Apps start at once", async () => {
    harness = await startHarness();
    await harness.connectApp("Open App");
    const oldPid = await pretendVersion(harness, "0.0.1");

    const apps = await Promise.all(["A", "B", "C"].map((name) => harness!.connectApp(name)));

    const replies = await Promise.all(apps.map((app) => app.browser("help")));
    expect(replies.map((r) => r.isError)).toEqual([false, false, false]);
    expect((await harness.daemonInfo()).pid).not.toBe(oldPid);
  });

  it("never replaces a newer Daemon", async () => {
    harness = await startHarness();
    await harness.connectApp("Newer App");
    const pid = await pretendVersion(harness, "999.0.0");

    const older = await harness.connectApp("Older App");

    expect((await older.browser("help")).isError).toBe(false);
    expect((await harness.daemonInfo()).pid).toBe(pid);
    expect(isProcessAlive(pid)).toBe(true);
  });

  it("lets a running call finish first, and stays paired", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const busy = await harness.connectApp("Busy App");
    await pairThroughPopup(busy, firefox);
    const oldPid = await pretendVersion(harness, "0.0.1");

    let finished = false;
    const call = busy.browser("wait 4000").finally(() => (finished = true));
    await new Promise((r) => setTimeout(r, 500));
    const starting = harness.connectApp("Updated App");
    // The old Daemon has been told to stop, and is still at work.
    await expect.poll(async () => (await harness!.daemonInfo()) as { draining?: boolean }).toMatchObject({ draining: true });
    expect(finished).toBe(false);
    expect(isProcessAlive(oldPid)).toBe(true);

    expect(await call).toMatchObject({ isError: false });
    const updated = await starting;
    expect((await harness.daemonInfo()).pid).not.toBe(oldPid);
    await updated.waitForBrowser("status", (r) => /extension connected/i.test(r.text));
    await busy.waitForBrowser("status", (r) => /extension connected/i.test(r.text));
  });
});
