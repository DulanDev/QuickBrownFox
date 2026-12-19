import { afterEach, describe, expect, it } from "vitest";
import {
  allowSharingAgain,
  isProcessAlive,
  pairThroughPopup,
  startHarness,
  type App,
  type Firefox,
  type Harness,
} from "./harness.ts";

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

const ARTICLE_TEXT = "The quick brown fox\n\njumps over the lazy dog.";

/** Ask for the page's text, and have the user allow its Site in the popup. */
async function allowRead(app: App, firefox: Firefox, site: string): Promise<void> {
  await app.browser("get text");
  const popup = await firefox.openPopup();
  await popup.waitForText(new RegExp(`Test App asks to read ${site.replace(/\./g, "\\.")}`));
  await popup.click(`Allow Read for ${site}`);
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
}

describe("Read consent", () => {
  it("fails get text at once without consent, naming the Site, and shows the request on the badge", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("www.qbf.test", "/text/article.html")}`);
    expect(await firefox.badgeText()).toBe("");

    const started = Date.now();
    const reply = await app.browser("get text");

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(reply.isError).toBe(true);
    expect(reply.text).toBe(
      "✗ get text\nno Read consent for qbf.test. Ask the user to allow it: they click the QuickBrownFox button " +
        "in the Firefox toolbar and choose Allow Read for qbf.test. Then try again.",
    );
    await expect.poll(() => firefox.badgeText()).toBe("1");
    const popup = await firefox.openPopup();
    const text = await popup.waitForText(/Test App asks to read qbf\.test/);
    expect(text).toMatch(/Allow Read/);
    expect(text).toMatch(/Deny/);
  });

  it("keeps failing after the user denies, and clears the request", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/article.html")}`);
    await app.browser("get text");

    const popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to read qbf\.test/);
    await popup.click("Deny qbf.test");

    await popup.waitForText(/^(?![\s\S]*Test App asks to read)/);
    await expect.poll(() => firefox.badgeText()).toBe("");
    expect(await popup.text()).toMatch(/Sites agents may read\n+None yet/i);
    expect((await app.browser("get text")).text).toMatch(/no Read consent for qbf\.test/);
  });

  it("returns the page's visible text once the user allows Read", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/article.html")}`);

    await allowRead(app, firefox, "qbf.test");

    const reply = await app.browser("get text");
    expect(reply.isError).toBe(false);
    expect(reply.text).toBe(`✓ get text\n${ARTICLE_TEXT}`);
    await expect.poll(() => firefox.badgeText()).toBe("");
  });

  it("covers every subdomain of the Site, and no other Site", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("www.qbf.test", "/text/article.html")}`);
    await allowRead(app, firefox, "qbf.test");

    const sub = await app.browser(`goto ${harness.siteUrl("a.b.qbf.test", "/text/article.html")}\nget text`);
    expect(sub.isError).toBe(false);
    expect(sub.text).toMatch(/✓ get text\nThe quick brown fox/);
    for (const host of ["other.test", "notqbf.test"] as const) {
      const other = await app.browser(`goto ${harness.siteUrl(host, "/text/article.html")}\nget text`);
      expect(other.text).toMatch(new RegExp(`no Read consent for ${host.replace(".", "\\.")}\\.`));
    }
  });

  it("caps the text", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/long.html")}`);
    await allowRead(app, firefox, "qbf.test");

    const reply = await app.browser("get text");

    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/^✓ get text\nLine 0001 of the long page/);
    expect(reply.text).not.toMatch(/Line 2000/);
    expect(reply.text).toMatch(/\n\[text cut at [\d,]+ characters: [\d,]+ more not shown\]$/);
    expect(reply.text.length).toBeLessThan(21_000);
  });

  it("fails again after the user revokes the Site in the popup", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/article.html")}`);
    await allowRead(app, firefox, "qbf.test");
    expect((await app.browser("get text")).isError).toBe(false);

    const popup = await firefox.openPopup();
    await popup.click("Revoke qbf.test");
    await popup.waitForText(/Sites agents may read\n+None yet/i);

    expect((await app.browser("get text")).text).toMatch(/no Read consent for qbf\.test/);
  });

  it("lasts across Daemon and Firefox restarts", async () => {
    harness = await startHarness();
    const profileDir = await harness.tempDir("qbf-profile-");
    const app = await harness.connectApp("Test App");
    const first = await harness.launchFirefox({ profileDir });
    await pairThroughPopup(app, first);
    const url = harness.siteUrl("qbf.test", "/text/article.html");
    await app.browser(`goto ${url}`);
    await allowRead(app, first, "qbf.test");

    await first.exit();
    const { pid } = await harness.daemonInfo();
    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid)).toBe(false);
    const second = await harness.launchFirefox({ profileDir });
    await app.waitForBrowser("status", (r) => !r.isError);
    await allowSharingAgain(second);

    const reply = await app.waitForBrowser(`goto ${url}\nget text`, (r) => !/not (connected|paired)/i.test(r.text));
    expect(reply.text).toMatch(/✓ get text\nThe quick brown fox/);
    expect(await (await second.openPopup()).text()).toMatch(/Sites agents may read\n+qbf\.test/i);
  });
});
