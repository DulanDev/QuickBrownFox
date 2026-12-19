import { afterEach, describe, expect, it } from "vitest";
import { allowSharingAgain, isProcessAlive, pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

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

/** Turn Read any site on in the popup, as the user does. */
async function turnOn(firefox: Firefox, how: "until Firefox closes" | "always"): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.click(`Read any site ${how}`);
  await popup.waitForText(/Read any site\n+On/i);
}

const NO_CONSENT = /no Read consent for qbf\.test/;

describe("Read any site", () => {
  it("is off at first, so a new Site needs consent", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/article.html")}`);

    expect((await app.browser("get text")).text).toMatch(NO_CONSENT);
    expect(await (await firefox.openPopup()).text()).toMatch(/Read any site\n+Off\./i);
  });

  it("lets agents read any Site without asking, drops waiting requests, and shows on the badge", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/article.html")}`);
    await app.browser("get text");
    await expect.poll(() => firefox.badgeText()).toBe("1");

    await turnOn(firefox, "until Firefox closes");

    await expect.poll(() => firefox.badgeText()).toBe("ANY");
    expect(await (await firefox.openPopup()).text()).not.toMatch(/^Requests$/im);
    expect((await app.browser("get text")).text).toMatch(/✓ get text\nThe quick brown fox/);
    const other = await app.browser(`goto ${harness.siteUrl("other.test", "/snapshot/form.html")}\nsnapshot -i`);
    expect(other.isError).toBe(false);
    expect(other.text).toMatch(/- button "Create account" \[ref=e\d+\]/);
    expect(await firefox.badgeText()).toBe("ANY");
  });

  it("shows the user's tabs in tab list on any Site", async () => {
    const { app, firefox, harness } = await pairedApp();
    await firefox.openTab(harness.siteUrl("other.test", "/text/article.html"));
    expect((await app.browser("tab list")).text).toMatch(/\(no consent\) other\.test/);

    await turnOn(firefox, "until Firefox closes");

    const listed = (await app.browser("tab list")).text;
    expect(listed).toContain(harness.siteUrl("other.test", "/text/article.html"));
    expect(listed).not.toMatch(/no consent/);
  });

  it("never covers Blocked sites", async () => {
    const { app, firefox, harness } = await pairedApp();
    await turnOn(firefox, "always");
    const popup = await firefox.openPopup();
    await popup.fill("Block a site", "qbf.test");
    await popup.click("Block");
    await popup.waitForText(/Blocked qbf\.test/);

    const reply = await app.browser(`goto ${harness.siteUrl("www.qbf.test", "/text/article.html")}`);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/qbf\.test is blocked by the user/);
    expect(await firefox.badgeText()).toBe("ANY");
  });

  it("turned off, needs consent again, and grants given before still work", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("other.test", "/text/article.html")}\nget text`);
    const popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to read other\.test/);
    await popup.click("Allow Read for other.test");
    await turnOn(firefox, "always");

    const off = await firefox.openPopup();
    await off.click("Turn off Read any site");
    await off.waitForText(/Read any site\n+Off\./i);

    await expect.poll(() => firefox.badgeText()).toBe("");
    expect((await app.browser("get text")).text).toMatch(/✓ get text\nThe quick brown fox/);
    expect((await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/article.html")}\nget text`)).text).toMatch(NO_CONSENT);
  });

  it("until Firefox closes is gone after a restart, and always survives Daemon and Firefox restarts", async () => {
    harness = await startHarness();
    const profileDir = await harness.tempDir("qbf-profile-");
    const first = await harness.launchFirefox({ profileDir });
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, first);
    const url = harness.siteUrl("qbf.test", "/text/article.html");
    await turnOn(first, "until Firefox closes");

    await first.exit();
    const second = await harness.launchFirefox({ profileDir });
    await app.waitForBrowser("status", (r) => !r.isError);
    await allowSharingAgain(second);
    const off = await app.waitForBrowser(`goto ${url}\nget text`, (r) => !/not (connected|paired)/i.test(r.text));
    expect(off.text).toMatch(NO_CONSENT);

    await turnOn(second, "always");
    await second.exit();
    const { pid } = await harness.daemonInfo();
    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid)).toBe(false);
    const third = await harness.launchFirefox({ profileDir });
    await app.waitForBrowser("status", (r) => !r.isError);
    await allowSharingAgain(third);

    const on = await app.waitForBrowser(`goto ${url}\nget text`, (r) => !/not (connected|paired)/i.test(r.text));
    expect(on.text).toMatch(/✓ get text\nThe quick brown fox/);
    expect(await (await third.openPopup()).text()).toMatch(/Read any site\n+On\. /i);
    expect(await third.badgeText()).toBe("ANY");
  });
});
