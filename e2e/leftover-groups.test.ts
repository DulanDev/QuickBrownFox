import { afterEach, describe, expect, it } from "vitest";
import { allowSharingAgain, pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired Firefox, and a Session of an App named Claude Code. */
async function start(): Promise<{ app: App; firefox: Firefox; harness: Harness; a: string; b: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Claude Code");
  await pairThroughPopup(app, firefox);
  return { app, firefox, harness, a: harness.fixtureUrl("/nav/a.html"), b: harness.fixtureUrl("/nav/b.html") };
}

/** The id of the user's tab on `site`, as the agent sees it without consent. */
async function userTabId(app: App, site: string): Promise<number> {
  const { text } = await app.browser("tab list");
  const id = text.split("\n").find((line) => line.endsWith(`(no consent) ${site}`))?.match(/tab (\d+)/)?.[1];
  if (id === undefined) throw new Error(`no user tab on ${site} in:\n${text}`);
  return Number(id);
}

/** Have the agent open `url` in a second agent tab, as goto does once the current tab is one of the user's, here on `site`. */
async function openAnother(app: App, site: string, url: string): Promise<void> {
  const id = await userTabId(app, site);
  expect((await app.browser(`tab select ${id}\ngoto ${url}`)).isError).toBe(false);
}

const urls = async (firefox: Firefox) => (await firefox.tabs()).map((t) => t.url);

describe("the popup's list of leftover agent tab groups", () => {
  it("shows a group once its Session ends, and Close closes its tabs", async () => {
    const { app, firefox, a } = await start();
    await app.browser(`goto ${a}`);
    await app.close();

    const popup = await firefox.openPopup();
    await popup.waitForText(/Tabs agents left open[\s\S]*\nClaude Code\n+Close 1 tab\n/i);
    await popup.click("Close 1 tab of Claude Code");

    await expect.poll(() => urls(firefox)).not.toContain(a);
    // With nothing left over, the popup says nothing of it.
    await expect.poll(() => popup.text()).not.toMatch(/left open/i);
  });

  it("gives the App's next Session a group of its own after the leftover one was closed", async () => {
    const { app, firefox, harness, a, b } = await start();
    await app.browser(`goto ${a}`);
    await app.close();
    const popup = await firefox.openPopup();
    await popup.waitForText(/Tabs agents left open/i);
    await popup.click("Close 1 tab of Claude Code");
    await expect.poll(() => urls(firefox)).not.toContain(a);

    const next = await harness.connectApp("Claude Code");
    expect(await next.browser(`goto ${b}`)).toEqual({ text: `✓ goto ${b}\nPage B\n${b}`, isError: false });

    expect((await firefox.tabs()).filter((t) => t.group !== undefined).map((t) => [t.group, t.url])).toEqual([["QBF - Claude Code", b]]);
    expect((await next.browser("tab list")).text).toMatch(/\* tab \d+ \(agent\): Page B/);
  });

  it("moves out a tab the user put in the group, and leaves it open", async () => {
    const { app, firefox, harness, b } = await start();
    const mine = harness.siteUrl("other.test", "/nav/b.html");
    const takenBack = harness.siteUrl("qbf.test", "/nav/a.html");
    await app.browser(`goto ${b}`);
    await firefox.openTab(mine);
    await openAnother(app, "other.test", takenBack);
    await firefox.ungroupTab(takenBack);
    await firefox.groupTab(mine, "QBF - Claude Code");
    // A tab the user took over is theirs, also once they put it back.
    await firefox.groupTab(takenBack, "QBF - Claude Code");
    await app.close();

    const popup = await firefox.openPopup();
    await popup.waitForText(/\nClaude Code\n+The 2 tabs you put in this group stay open\.\n+Close 1 tab\n/);
    await popup.click("Close 1 tab of Claude Code");

    await expect.poll(() => urls(firefox)).not.toContain(b);
    const kept = (await firefox.tabs()).filter((t) => [mine, takenBack].includes(t.url));
    expect(kept.map((t) => t.group)).toEqual([undefined, undefined]);
  });

  it("leaves out a group that a live Session owns or adopts, and follows along while the popup is open", async () => {
    const { app, firefox, harness, a, b } = await start();
    await app.browser(`goto ${a}`);
    const popup = await firefox.openPopup();
    expect(await popup.text()).not.toMatch(/left open/i);

    await app.close();
    await popup.waitForText(/Tabs agents left open[\s\S]*Close 1 tab\n/i);

    const next = await harness.connectApp("Claude Code");
    await next.browser(`goto ${b}`);
    await expect.poll(() => popup.text()).not.toMatch(/left open/i);
  });

  it("closes nothing in a group a Session adopted after the popup listed it, nor any other tab", async () => {
    const { app, firefox, harness, a, b } = await start();
    const mine = harness.siteUrl("other.test", "/nav/b.html");
    await firefox.openTab(mine);
    await app.browser(`goto ${a}`);
    const id = await userTabId(app, "other.test");
    await app.close();
    const popup = await firefox.openPopup();
    await popup.waitForText(/Close 1 tab\n/);
    const [listed] = (await popup.send({ type: "leftovers" })) as { tabIds: number[] }[];
    const next = await harness.connectApp("Claude Code");
    await next.browser(`goto ${b}`);

    // What Close sends from a popup that still shows the old list.
    expect(await popup.send({ type: "close-leftovers", shown: [...listed!.tabIds, id] })).toEqual([]);

    expect(await urls(firefox)).toEqual(expect.arrayContaining([a, b, mine]));
    expect((await next.browser("reload")).isError).toBe(false);
  });

  it("keeps a tab open that the user opened from a tab of their own in the group", async () => {
    const { app, firefox, harness, a } = await start();
    const mine = harness.siteUrl("qbf.test", "/after/page.html");
    const opened = harness.siteUrl("qbf.test", "/nav/b.html");
    await app.browser(`goto ${a}`);
    await firefox.openTab(mine);
    await firefox.groupTab(mine, "QBF - Claude Code");
    await firefox.clickLink("Page B in a new tab");
    await expect.poll(async () => (await firefox.tabs()).find((t) => t.url === opened)?.group).toBe("QBF - Claude Code");
    await app.close();

    const popup = await firefox.openPopup();
    await popup.waitForText(/\nClaude Code\n+The 2 tabs you put in this group stay open\.\n+Close 1 tab\n/);
    await popup.click("Close 1 tab of Claude Code");

    await expect.poll(() => urls(firefox)).not.toContain(a);
    expect(await urls(firefox)).toEqual(expect.arrayContaining([mine, opened]));
  });

  it("doesn't list a live Session's group after the link to the Daemon dropped, until that Session ends", async () => {
    const { app, firefox, a } = await start();
    await app.browser(`goto ${a}`);
    const popup = await firefox.openPopup();

    // The App and its Session live on in the Daemon, whatever happens to the link.
    await popup.click("Un-pair");
    await popup.waitForText(/Not paired/i);
    expect(await popup.text()).not.toMatch(/left open/i);
    await pairThroughPopup(app, firefox);
    expect(await (await firefox.openPopup()).text()).not.toMatch(/left open/i);

    await app.close();
    const after = await firefox.openPopup();
    await after.waitForText(/Tabs agents left open[\s\S]*\nClaude Code\n+Close 1 tab\n/i);
  });

  it("never lists a group the user made, whatever its title", async () => {
    const { app, firefox, harness, a, b } = await start();
    await firefox.openTab(b);
    await firefox.groupTab(b, "QBF - Claude Code");
    await app.browser(`goto ${a}`);
    await app.close();
    const popup = await firefox.openPopup();

    // Only the extension's own group, numbered because the user's has the title.
    expect(await popup.waitForText(/Tabs agents left open/i)).toMatch(/\nClaude Code\n+Close 1 tab\n/);
    await popup.click("Close 1 tab of Claude Code");

    await expect.poll(() => urls(firefox)).not.toContain(a);
    expect((await firefox.tabs()).find((t) => t.url === b)?.group).toBe("QBF - Claude Code");
    await expect.poll(() => popup.text()).not.toMatch(/left open/i);
  });

  it("closes each group on its own or all of them, and tells two groups of one App apart", async () => {
    const { app, firefox, harness, a, b } = await start();
    const second = await harness.connectApp("Claude Code");
    const desktop = await harness.connectApp("Claude Desktop");
    const c = harness.siteUrl("qbf.test", "/nav/a.html");
    const d = harness.siteUrl("other.test", "/nav/b.html");
    const mine = harness.siteUrl("www.qbf.test", "/nav/a.html");
    await app.browser(`goto ${a}`);
    await second.browser(`goto ${b}`);
    await desktop.browser(`goto ${c}`);
    await firefox.openTab(mine);
    await openAnother(desktop, "qbf.test", d);
    await Promise.all([app.close(), second.close(), desktop.close()]);
    const popup = await firefox.openPopup();
    await popup.waitForText(
      /\nClaude Code · QBF - Claude Code\n+Close 1 tab\n+Claude Code · QBF - Claude Code \(2\)\n+Close 1 tab\n+Claude Desktop\n+Close 2 tabs\n+Close all 4 tabs\n/,
    );

    await popup.click("Close 1 tab of Claude Code · QBF - Claude Code (2)");

    await popup.waitForText(/\nClaude Code\n+Close 1 tab\n+Claude Desktop\n+Close 2 tabs\n+Close all 3 tabs\n/);
    expect(await urls(firefox)).not.toContain(b);
    expect(await urls(firefox)).toEqual(expect.arrayContaining([a, c, d, mine]));

    // The user drags a tab out meanwhile: it is theirs now, and the popup counts again.
    await firefox.ungroupTab(d);
    await popup.waitForText(/\nClaude Desktop\n+Close 1 tab\n+Close all 2 tabs\n/);
    await popup.click("Close all 2 tabs");

    await expect.poll(() => popup.text()).not.toMatch(/left open/i);
    expect((await urls(firefox)).filter((url) => [a, b, c, d, mine].includes(url)).sort()).toEqual([d, mine].sort());
  });

  it("doesn't list a group from before Firefox restarted, and leaves its tabs alone", async () => {
    harness = await startHarness();
    const profileDir = await harness.tempDir("qbf-profile-");
    const first = await harness.launchFirefox({ profileDir, restoreTabs: true });
    const app = await harness.connectApp("Claude Code");
    await pairThroughPopup(app, first);
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");
    await app.browser(`goto ${a}`);
    await app.close();
    await (await first.openPopup()).waitForText(/Tabs agents left open/i);
    await first.exit();

    const restarted = await harness.launchFirefox({ profileDir, restoreTabs: true });
    // Firefox brought the group back, but the extension can't tell which of its tabs are the user's.
    await expect.poll(async () => (await restarted.tabs()).find((t) => t.url === a)?.group).toBe("QBF - Claude Code");
    // Firefox may have forgotten that the user lets it share data: see allowSharingAgain.
    if (/Paired, but/.test(await (await restarted.openPopup()).waitForText(/^Paired[.,]/m))) await allowSharingAgain(restarted);
    expect(await (await restarted.openPopup()).text()).not.toMatch(/left open/i);

    // Nor does a new Session adopt it: its own group is listed, once it ends.
    const next = await harness.connectApp("Claude Code");
    await next.waitForBrowser("status", (r) => /extension connected/i.test(r.text));
    await next.browser(`goto ${b}`);
    await next.close();
    const popup = await restarted.openPopup();
    await popup.waitForText(/\nClaude Code\n+Close 1 tab\n/);
    await popup.click("Close 1 tab of Claude Code");
    await expect.poll(() => urls(restarted)).not.toContain(b);
    expect((await restarted.tabs()).find((t) => t.url === a)?.group).toBe("QBF - Claude Code");
  });
});
