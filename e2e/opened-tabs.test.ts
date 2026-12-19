import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const NEW_TAB = "getByRole('link', {name: 'Page B in a new tab'})";
const OPEN_WINDOW = "getByRole('button', {name: 'Open a window'})";
const STAY = "getByRole('button', {name: 'Stay'})";
const GROUP = "QBF - Test App";

/**
 * A paired App, with its agent tab on the actions fixture on qbf.test, and
 * the user's Interact consent for qbf.test, given always.
 */
async function onPage(): Promise<{ app: App; firefox: Firefox; harness: Harness; url: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = harness.siteUrl("qbf.test", "/after/page.html");
  await app.browser(`goto ${url}`);
  expect((await app.browser(`click ${STAY}`)).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  return { app, firefox, harness, url };
}

/** The id of the tab `tab list` shows on `url`, and its line. */
async function listed(app: App, url: string): Promise<{ id: string; line: string }> {
  const list = (await app.browser("tab list")).text;
  const line = list.split("\n").find((l) => l.endsWith(` — ${url}`));
  const id = line && /tab (\d+)/.exec(line)?.[1];
  if (!line || !id) throw new Error(`no tab on ${url} in:\n${list}`);
  return { id, line };
}

describe("tabs opened from an agent tab", () => {
  it("puts a tab a target=_blank link opens in the Session's group, where the agent can act", async () => {
    const { app, firefox, harness } = await onPage();
    const b = harness.siteUrl("qbf.test", "/nav/b.html");

    const reply = await app.browser(`click ${NEW_TAB}`);

    expect(reply.text).toMatch(new RegExp(`\\nopened tab \\d+ \\(agent[^\\n]*${escape(b)}$`));
    await expect.poll(async () => (await firefox.tabs()).find((t) => t.url === b)?.group).toBe(GROUP);
    const { id, line } = await listed(app, b);
    expect(line).toMatch(/\(agent/);
    // The agent can switch to it and act there.
    const there = await app.browser(`tab select ${id}\nget text h1\ngoto ${harness.siteUrl("qbf.test", "/after/page.html")}\nclick ${STAY}`);
    expect(there.isError, there.text).toBe(false);
    expect((await firefox.tabs()).filter((t) => t.group === GROUP)).toHaveLength(2);
  });

  it("puts a tab window.open opens in the Session's group too, once the user allows pop-ups", async () => {
    const { app, firefox, harness, url } = await onPage();
    const a = harness.siteUrl("qbf.test", "/nav/a.html");
    await app.browser(`click ${OPEN_WINDOW}`);
    await firefox.allowPopups(url);

    const reply = await app.browser(`click ${OPEN_WINDOW}`);

    expect(reply.text).toMatch(new RegExp(`\\nopened tab \\d+ \\(agent`));
    await expect.poll(async () => (await firefox.tabs()).find((t) => t.url === a)?.group).toBe(GROUP);
  });

  it("makes the tab of a sign-in popup window an agent tab, and leaves it in its window", async () => {
    const { app, firefox, harness, url } = await onPage();
    const popup = harness.siteUrl("qbf.test", "/nav/b.html?signin");
    await app.browser(`click ${OPEN_WINDOW}`);
    await firefox.allowPopups(url);

    const reply = await app.browser(`click getByRole('button', {name: 'Sign in with a popup'})`);

    // A popup window's tab cannot join a group, so it stays out of it, but the agent can act there.
    expect(reply.text).toMatch(new RegExp(`\\nopened tab \\d+ \\(agent[^\\n]*${escape(popup)}$`));
    const { id } = await listed(app, popup);
    const there = await app.browser(`tab select ${id}\nget text h1\nreload`);
    expect(there.isError, there.text).toBe(false);
    expect((await firefox.tabs()).find((t) => t.url === popup)).toBeDefined();
  });

  it("never puts a tab the user opens from their own tab in a group", async () => {
    const { app, firefox, harness, url } = await onPage();
    const b = harness.siteUrl("qbf.test", "/nav/b.html");
    await firefox.openTab(url);

    await firefox.clickLink("Page B in a new tab");

    await expect.poll(async () => (await firefox.tabs()).some((t) => t.url === b)).toBe(true);
    // Joining a group takes a moment: make sure it does not happen.
    for (const deadline = Date.now() + 1_500; Date.now() < deadline; ) {
      expect((await firefox.tabs()).find((t) => t.url === b)).not.toHaveProperty("group");
      await new Promise((r) => setTimeout(r, 100));
    }
    expect((await listed(app, b)).line).not.toMatch(/\(agent/);
  });
});

describe("tabs the user takes back", () => {
  it("fails an action on a tab the user moved out of the group as taken over, but still reads it", async () => {
    const { app, firefox, url } = await onPage();
    await firefox.ungroupTab(url);

    const reply = await app.browser(`click ${STAY}`);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(new RegExp(`^✗ click ${escape(STAY)}\\nthis tab was taken over by the user`));
    // It is a user tab now: the agent reads it under Read consent, which Interact consent implies.
    expect((await app.browser("get text h1")).text).toBe("✓ get text h1\nActions");
    expect((await firefox.tabs()).find((t) => t.url === url)).not.toHaveProperty("group");
  });
});

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
