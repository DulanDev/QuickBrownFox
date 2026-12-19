import { afterEach, describe, expect, it } from "vitest";
import type { Popup } from "./popup.ts";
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

/** The popup's Blocked sites section, from its heading to the next one. */
function blockedSection(popupText: string): string {
  const start = popupText.search(/^Blocked sites$/im);
  expect(start, `the popup has no Blocked sites section:\n${popupText}`).toBeGreaterThanOrEqual(0);
  const rest = popupText.slice(start);
  const end = rest.search(/\n\s*Audit log$/im);
  return end < 0 ? rest : rest.slice(0, end);
}

/** Type `input` into the Block a site field and press Block, as the user does. */
async function block(popup: Popup, input: string): Promise<void> {
  await popup.fill("Block a site", input);
  await popup.click("Block");
}

const BLOCKED = (site: string) => `${site} is blocked by the user. QuickBrownFox never reads, opens or acts on it.`;

describe("Blocked sites", () => {
  it("adds a Site from a URL or host in the popup, rejects input with no Site, and removes it again", async () => {
    const { firefox, harness } = await pairedApp();
    const popup = await firefox.openPopup();
    expect(blockedSection(await popup.text())).toMatch(/None/);

    await block(popup, harness.siteUrl("a.b.qbf.test", "/text/article.html?x=1"));
    await popup.waitForText(/Blocked qbf\.test\./);
    await block(popup, "WWW.Other.TEST");
    await popup.waitForText(/Blocked other\.test\./);
    expect(blockedSection(await popup.text())).toMatch(/^Blocked sites\n+qbf\.test\nUnblock\nother\.test\nUnblock\n/i);

    await block(popup, "about:config");
    await popup.waitForText(/"about:config" is not a site/);
    await block(popup, "   ");
    await popup.waitForText(/Type a site to block, such as example\.com\./);

    await popup.click("Unblock qbf.test");
    const text = await popup.waitForText(/Blocked sites\n+other\.test\nUnblock\n/i);
    expect(blockedSection(text)).not.toMatch(/qbf\.test/);
  });

  it("refuses goto, get text, get url, get title and tab select on a Blocked site and its subdomains, asking the user for nothing", async () => {
    const { app, firefox, harness } = await pairedApp();
    const popup = await firefox.openPopup();
    await block(popup, "qbf.test");
    await popup.waitForText(/Blocked sites\n+qbf\.test/i);

    for (const host of ["qbf.test", "a.b.qbf.test"] as const) {
      const url = harness.siteUrl(host, "/text/article.html");
      expect(await app.browser(`goto ${url}`)).toEqual({ text: `✗ goto ${url}\n${BLOCKED("qbf.test")}`, isError: true });
    }
    // A Site whose name merely contains the Blocked one is another Site.
    expect((await app.browser(`goto ${harness.siteUrl("notqbf.test", "/nav/a.html")}`)).isError).toBe(false);

    await firefox.openTab(harness.siteUrl("www.qbf.test", "/text/article.html"));
    const listed = (await app.browser("tab list")).text;
    expect(listed).toMatch(/^ {2}tab \d+: \(no consent\) qbf\.test$/m);
    expect(listed).not.toMatch(/Article|article\.html/);
    const id = Number(listed.match(/tab (\d+): \(no consent\) qbf\.test/)![1]);

    const selected = await app.browser(`tab select ${id}`);
    expect(selected.isError).toBe(false);
    for (const what of ["text", "url", "title"]) {
      expect(await app.browser(`get ${what}`)).toEqual({ text: `✗ get ${what}\n${BLOCKED("qbf.test")}`, isError: true });
    }
    expect(await app.browser("snapshot -i")).toEqual({ text: `✗ snapshot --interactive\n${BLOCKED("qbf.test")}`, isError: true });

    expect(await firefox.badgeText()).toBe("");
    const after = await (await firefox.openPopup()).text();
    expect(after, "the popup shows no Requests section").not.toMatch(/^Requests$/im);
    expect((await firefox.tabs()).map((t) => t.url)).not.toContain(harness.siteUrl("qbf.test", "/text/article.html"));
  });

  it("revokes the Site's Read grant and drops its pending request, and unblocking restores neither", async () => {
    const { app, firefox, harness } = await pairedApp();
    await firefox.openTab(harness.siteUrl("qbf.test", "/text/article.html"));
    await firefox.openTab(harness.siteUrl("other.test", "/text/article.html"));
    const list = (await app.browser("tab list")).text;
    const qbf = Number(list.match(/tab (\d+): \(no consent\) qbf\.test/)![1]);
    const other = Number(list.match(/tab (\d+): \(no consent\) other\.test/)![1]);

    // The user allows qbf.test; other.test's request is still waiting.
    await app.browser(`tab select ${qbf}\nget text`);
    const popup = await firefox.openPopup();
    await popup.click("Allow Read for qbf.test");
    await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
    await app.browser(`tab select ${other}\nget text`);
    await popup.waitForText(/Test App asks to read other\.test/);
    await expect.poll(() => firefox.badgeText()).toBe("1");

    await block(popup, "qbf.test");
    await popup.waitForText(/Blocked qbf\.test\./);
    await block(popup, "other.test");
    const blocked = await popup.waitForText(/Blocked sites\n+qbf\.test\nUnblock\nother\.test/i);
    expect(blocked).toMatch(/Sites agents may read\n+None yet/i);
    expect(blocked, "the popup shows no Requests section").not.toMatch(/^Requests$/im);
    await expect.poll(() => firefox.badgeText()).toBe("");

    await popup.click("Unblock qbf.test");
    await popup.waitForText(/Blocked sites\n+other\.test\nUnblock\n/i);
    await popup.click("Unblock other.test");
    await popup.waitForText(/Blocked sites\n+None/i);
    expect((await app.browser(`tab select ${qbf}\nget text`)).text).toMatch(/no Read consent for qbf\.test\./);
  });

  it("refuses a history step that lands on a Blocked site, without telling its URL or title, and goto leaves it in the same agent tab", async () => {
    const { app, firefox, harness } = await pairedApp();
    const article = harness.siteUrl("qbf.test", "/text/article.html");
    await app.browser(`goto ${article}\ngoto ${harness.siteUrl("other.test", "/nav/b.html")}`);
    const popup = await firefox.openPopup();
    await block(popup, "qbf.test");
    await popup.waitForText(/Blocked qbf\.test\./);

    expect(await app.browser("back")).toEqual({ text: `✗ back\n${BLOCKED("qbf.test")}`, isError: true });
    expect(await app.browser("get url")).toEqual({ text: `✗ get url\n${BLOCKED("qbf.test")}`, isError: true });

    const a = harness.siteUrl("notqbf.test", "/nav/a.html");
    expect((await app.browser(`goto ${a}`)).isError).toBe(false);
    const agentTabs = (await firefox.tabs()).filter((t) => t.group === "QBF - Test App");
    expect(agentTabs.map((t) => t.url)).toEqual([a]);
    expect(await firefox.badgeText()).toBe("");
  });

  it("records each refusal in the audit log with its reason", async () => {
    const { app, firefox, harness } = await pairedApp();
    const popup = await firefox.openPopup();
    await block(popup, "qbf.test");
    await popup.waitForText(/Blocked sites\n+qbf\.test/i);
    const url = harness.siteUrl("qbf.test", "/text/article.html");

    await app.browser(`goto ${url}`);

    const text = await (await firefox.openPopup()).waitForText(/goto http:\/\/qbf\.test/);
    expect(text).toContain(`goto ${url} · qbf.test · refused: ${BLOCKED("qbf.test")}`);
  });

  it("lasts across Daemon and Firefox restarts", async () => {
    harness = await startHarness();
    const profileDir = await harness.tempDir("qbf-profile-");
    const app = await harness.connectApp("Test App");
    const first = await harness.launchFirefox({ profileDir });
    await pairThroughPopup(app, first);
    const popup = await first.openPopup();
    await block(popup, "qbf.test");
    await popup.waitForText(/Blocked sites\n+qbf\.test/i);

    await first.exit();
    const { pid } = await harness.daemonInfo();
    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid)).toBe(false);
    const second = await harness.launchFirefox({ profileDir });
    await app.waitForBrowser("status", (r) => !r.isError);
    await allowSharingAgain(second);

    const url = harness.siteUrl("qbf.test", "/text/article.html");
    const reply = await app.waitForBrowser(`goto ${url}`, (r) => !/not (connected|paired)/i.test(r.text));
    expect(reply).toEqual({ text: `✗ goto ${url}\n${BLOCKED("qbf.test")}`, isError: true });
    expect(blockedSection(await (await second.openPopup()).text())).toMatch(/qbf\.test/);
  });
});
