import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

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

/** The id `tab list` gives the tab whose line matches `line`. */
async function tabId(app: App, line: RegExp): Promise<number> {
  const { text } = await app.browser("tab list");
  const match = text.split("\n").find((l) => line.test(l))?.match(/tab (\d+)/);
  if (!match) throw new Error(`no tab matches ${line} in:\n${text}`);
  return Number(match[1]);
}

/** Have the user allow Read for qbf.test in the popup, after the agent asked for it. */
async function allowRead(firefox: Firefox): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
}

const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

describe("tab list", () => {
  it("shows agent tabs in full and marks the current one, but user tabs only by Site without Read consent", async () => {
    const { app, firefox, harness } = await pairedApp();
    const a = harness.fixtureUrl("/nav/a.html");
    const article = harness.siteUrl("www.qbf.test", "/text/article.html");
    const other = harness.siteUrl("other.test", "/nav/b.html");
    await app.browser(`goto ${a}`);
    await firefox.openTab(article);
    await firefox.openTab(other);

    const reply = await app.browser("tab list");

    expect(reply.isError).toBe(false);
    const lines = reply.text.split("\n");
    expect(lines[0]).toBe("✓ tab list");
    expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^\\* tab \\d+ \\(agent\\): Page A — ${esc(a)}$`)));
    expect(lines).toContainEqual(expect.stringMatching(/^ {2}tab \d+: \(no consent\) qbf\.test$/));
    expect(lines).toContainEqual(expect.stringMatching(/^ {2}tab \d+: \(no consent\) other\.test$/));
    expect(reply.text).not.toMatch(/Article|Page B|article\.html|b\.html/);
    // Listing asks the user for nothing.
    expect(await firefox.badgeText()).toBe("");
  });
});

describe("help tab", () => {
  it("asks agents to close their tabs when the task is done, unless the user still needs them", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    expect((await app.browser("help tab")).text).toMatch(/When your task is done, close the agent tabs you opened, unless the user still needs them/);
  });
});

describe("tab select", () => {
  it("reads a user tab only under Read consent, and lists it in full once allowed", async () => {
    const { app, firefox, harness } = await pairedApp();
    const article = harness.siteUrl("www.qbf.test", "/text/article.html");
    await firefox.openTab(article);
    const id = await tabId(app, /\(no consent\) qbf\.test/);

    const selected = await app.browser(`tab select ${id}`);
    expect(selected).toEqual({ text: `✓ tab select ${id}\ntab ${id}: (no consent) qbf.test`, isError: false });

    for (const what of ["text", "url", "title"]) {
      const denied = await app.browser(`get ${what}`);
      expect(denied.isError).toBe(true);
      expect(denied.text).toMatch(new RegExp(`^✗ get ${what}\\nno Read consent for qbf\\.test\\.`));
    }

    await allowRead(firefox);

    const read = await app.browser("get url\nget title\nget text");
    expect(read).toEqual({
      text: `✓ get url\n${article}\n✓ get title\nArticle\n✓ get text\nThe quick brown fox\n\njumps over the lazy dog.`,
      isError: false,
    });
    expect((await app.browser("tab list")).text).toContain(`\n* tab ${id} (in front): Article — ${article}`);
  });

  it("never activates the tab or brings it to the front", async () => {
    const { app, firefox, harness } = await pairedApp();
    const article = harness.siteUrl("qbf.test", "/text/article.html");
    const b = harness.siteUrl("other.test", "/nav/b.html");
    await app.browser(`goto ${harness.fixtureUrl("/nav/a.html")}`);
    await firefox.openTab(article);
    await firefox.openTab(b);
    const userTab = await tabId(app, /\(no consent\) qbf\.test/);
    const agentTab = await tabId(app, /\(agent\)/);

    expect((await app.browser(`tab select ${userTab}`)).isError).toBe(false);
    expect((await firefox.tabs()).find((t) => t.active)?.url).toBe(b);
    expect((await app.browser(`tab select ${agentTab}`)).isError).toBe(false);
    expect((await firefox.tabs()).find((t) => t.active)?.url).toBe(b);
  });

  it("makes later commands act on the selected tab, switching back and forth", async () => {
    const { app, firefox, harness } = await pairedApp();
    const a = harness.fixtureUrl("/nav/a.html");
    await app.browser(`goto ${a}`);
    await firefox.openTab(harness.siteUrl("other.test", "/nav/b.html"));
    const agentTab = await tabId(app, /\(agent\): Page A/);
    const userTab = await tabId(app, /\(no consent\) other\.test/);

    expect((await app.browser(`tab select ${userTab}\nget url`)).text).toMatch(/✗ step 2 of 2 failed: get url\nno Read consent for other\.test\./);
    const back = await app.browser(`tab select ${agentTab}\nget url\nget title`);
    expect(back).toEqual({
      text: `✓ tab select ${agentTab}\ntab ${agentTab} (agent): Page A — ${a}\n✓ get url\n${a}\n✓ get title\nPage A`,
      isError: false,
    });
  });

  it("never acts on a user tab: reload fails, and goto opens an agent tab instead", async () => {
    const { app, firefox, harness } = await pairedApp();
    const article = harness.siteUrl("qbf.test", "/text/article.html");
    const a = harness.fixtureUrl("/nav/a.html");
    await firefox.openTab(article);
    const id = await tabId(app, /\(no consent\) qbf\.test/);

    const reload = await app.browser(`tab select ${id}\nreload`);
    expect(reload.isError).toBe(true);
    expect(reload.text).toMatch(/✗ step 2 of 2 failed: reload\nthis tab is not one of this Session's agent tabs/);
    // The refusal leaves the tab selected: reading it still asks for its Site's consent.
    expect((await app.browser("get url")).text).toMatch(/^✗ get url\nno Read consent for qbf\.test\./);

    await app.browser(`tab select ${id}\ngoto ${a}`);
    const tabs = await firefox.tabs();
    expect(tabs.find((t) => t.url === article)).toBeDefined();
    expect(tabs.find((t) => t.url === a)?.group).toBe("QBF - Test App");
  });

  it("fails on a tab that isn't listed", async () => {
    const { app } = await pairedApp();
    const reply = await app.browser("tab select 99999");
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^✗ tab select 99999\nthere is no tab 99999, or it is on a page QuickBrownFox never reads\. Run `tab list` to see the tabs\.$/);
  });

  it("checks its argument is a tab id", async () => {
    const { app } = await pairedApp();
    expect((await app.browser("tab select abc")).text).toMatch(/tab select: "abc" is not a tab id/);
    expect((await app.browser("tab open 3")).text).toMatch(/tab: unknown action "open", expected one of: list, select, close/);
  });
});

describe("tab close", () => {
  it("closes the current agent tab, after which the Session has no tab until the next goto", async () => {
    const { app, firefox, harness } = await pairedApp();
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");
    await app.browser(`goto ${a}`);
    const id = await tabId(app, /\(agent\): Page A/);

    expect(await app.browser("tab close")).toEqual({ text: `✓ tab close\nclosed tab ${id}`, isError: false });
    expect((await firefox.tabs()).find((t) => t.url === a)).toBeUndefined();
    expect((await app.browser("get url")).text).toMatch(/^✗ get url\nthis Session has no tab yet\. Run `goto <url>` first\.$/);

    await app.browser(`goto ${b}`);
    expect((await firefox.tabs()).find((t) => t.url === b)?.group).toBe("QBF - Test App");
  });

  it("closes another of the Session's agent tabs by id, keeping the current tab", async () => {
    const { app, firefox, harness } = await pairedApp();
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");
    await app.browser(`goto ${a}`);
    const first = await tabId(app, /\(agent\): Page A/);
    // Selecting a user tab makes the next goto open a second agent tab.
    await firefox.openTab(harness.siteUrl("other.test", "/nav/b.html"));
    const user = await tabId(app, /\(no consent\) other\.test/);
    await app.browser(`tab select ${user}\ngoto ${b}`);

    expect((await app.browser(`tab close ${first}`)).text).toBe(`✓ tab close ${first}\nclosed tab ${first}`);
    expect((await firefox.tabs()).find((t) => t.url === a)).toBeUndefined();
    expect((await app.browser("get url")).text).toBe(`✓ get url\n${b}`);
    // A wrong id fails, and leaves the current tab alone.
    expect((await app.browser("tab close 99999")).isError).toBe(true);
    expect((await app.browser("get url")).text).toBe(`✓ get url\n${b}`);
  });

  it("never closes a user tab", async () => {
    const { app, firefox, harness } = await pairedApp();
    const article = harness.siteUrl("qbf.test", "/text/article.html");
    await firefox.openTab(article);
    const id = await tabId(app, /\(no consent\) qbf\.test/);

    const reply = await app.browser(`tab close ${id}`);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(new RegExp(`^✗ tab close ${id}\\nthis tab is not one of this Session's agent tabs`));
    expect((await firefox.tabs()).find((t) => t.url === article)).toBeDefined();
  });

  it("needs a tab: the current one, or an id", async () => {
    const { app } = await pairedApp();
    expect((await app.browser("tab close")).text).toMatch(/^✗ tab close\nthis Session has no tab yet/);
    expect((await app.browser("tab close abc")).text).toMatch(/tab close: "abc" is not a tab id/);
    expect((await app.browser("tab close 99999")).text).toMatch(/^✗ tab close 99999\nthe tab was closed/);
  });
});
