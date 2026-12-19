import { afterEach, describe, expect, it } from "vitest";
import { allowSharingAgain, pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function pairedApp(): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  return { app, firefox, harness };
}

/** Press Stop in the popup, as the user does, and wait for the popup to show it, which it does once Stop is saved. */
async function pressStop(firefox: Firefox): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.click("Stop all agents");
  await popup.waitForText(/Stopped/);
}

const STOPPED = /Stopped by the user/;

describe("Stop", () => {
  it("fails a step that is still running, at once", async () => {
    const { app, firefox, harness } = await pairedApp();
    // A page that never arrives: the goto would wait for it for 30 seconds.
    const running = app.browser(`goto ${harness.fixtureUrl("/hang")}`);
    await new Promise((r) => setTimeout(r, 500));

    const pressed = Date.now();
    await pressStop(firefox);
    const reply = await running;

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(STOPPED);
    expect(Date.now() - pressed).toBeLessThan(10_000);
  });

  it("refuses every App's calls, and closes no tab or group", async () => {
    const { app: first, firefox, harness } = await pairedApp();
    const second = await harness.connectApp("Second App");
    await first.browser(`goto ${harness.siteUrl("qbf.test", "/text/article.html")}`);
    await second.browser(`goto ${harness.siteUrl("other.test", "/text/article.html")}`);
    const before = await firefox.tabs();
    expect(before.map((t) => t.group)).toEqual(expect.arrayContaining(["QBF - Test App", "QBF - Second App"]));

    await pressStop(firefox);

    for (const [app, url] of [
      [first, harness.siteUrl("qbf.test", "/snapshot/form.html")],
      [second, harness.siteUrl("other.test", "/snapshot/form.html")],
    ] as const) {
      for (const command of ["get title", "tab list", `goto ${url}`]) {
        const reply = await app.browser(command);
        expect(reply.isError, command).toBe(true);
        expect(reply.text, command).toMatch(STOPPED);
      }
    }
    expect(await firefox.tabs()).toEqual(before);
  });

  it("shows in the popup and on the badge until Resume", async () => {
    const { firefox } = await pairedApp();
    expect(await (await firefox.openPopup()).text()).toMatch(/^Stop all agents$/m);

    await pressStop(firefox);

    await expect.poll(() => firefox.badgeText()).toBe("STOP");
    const popup = await firefox.openPopup();
    expect(await popup.text()).toMatch(/Every agent call fails until you press Resume/);
    await popup.click("Resume");
    await popup.waitForText(/^Stop all agents$/m);
    await expect.poll(() => firefox.badgeText()).toBe("");
  });

  it("lets the next call run after Resume, in the same Session, with its grants as they were", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/article.html")}\nget text`);
    const consent = await firefox.openPopup();
    await consent.waitForText(/Test App asks to read qbf\.test/);
    await consent.click("Allow Read for qbf.test");
    await consent.waitForText(/Revoke/);
    await pressStop(firefox);
    expect((await app.browser("get text")).text).toMatch(STOPPED);

    const popup = await firefox.openPopup();
    await popup.click("Resume");
    await popup.waitForText(/^Stop all agents$/m);

    const reply = await app.browser("get text");
    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/✓ get text\nThe quick brown fox/);
  });

  it("records each refused call in the Audit log", async () => {
    const { app, firefox, harness } = await pairedApp();
    const url = harness.siteUrl("qbf.test", "/text/article.html");
    await pressStop(firefox);

    await app.browser(`goto ${url}`);
    await app.browser("tab list");

    const text = await (await firefox.openPopup()).waitForText(/tab list · no Site/);
    expect(text).toMatch(/Test App · Session s-[0-9a-f]{6}\ntab list · no Site · refused: Stopped by the user/);
    expect(text).toContain(`goto ${url} · qbf.test · refused: Stopped by the user`);
  });

  it("lasts across a restart of Firefox, until Resume", async () => {
    harness = await startHarness();
    const profileDir = await harness.tempDir("qbf-profile-");
    const first = await harness.launchFirefox({ profileDir });
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, first);
    await pressStop(first);

    await first.exit();
    const second = await harness.launchFirefox({ profileDir });
    const reply = await app.waitForBrowser("tab list", (r) => !/not (connected|paired)/i.test(r.text));

    expect(reply.text).toMatch(STOPPED);
    await expect.poll(() => second.badgeText()).toBe("STOP");
    const popup = await second.openPopup();
    await popup.click("Resume");
    await popup.waitForText(/^Stop all agents$/m);
    await allowSharingAgain(second);
    expect((await app.browser("tab list")).isError).toBe(false);
  });
});
