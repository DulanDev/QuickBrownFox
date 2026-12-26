import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";
import type { Popup } from "./popup.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const ALERT = "getByRole('button', {name: 'Alert'})";
const CONFIRM = "getByRole('button', {name: 'Confirm'})";
const PROMPT = "getByRole('button', {name: 'Prompt'})";

/**
 * A paired App, with its agent tab on the dialogs fixture on qbf.test, and
 * the user's Interact consent for qbf.test, given always.
 */
async function onPage(): Promise<{ app: App; firefox: Firefox; harness: Harness; url: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = harness.siteUrl("qbf.test", "/dialogs/page.html");
  await app.browser(`goto ${url}`);
  expect((await app.browser(`dialog accept`)).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  return { app, firefox, harness, url };
}

/** The page's answer line, after the step. */
async function out(app: App): Promise<string> {
  const reply = await app.browser("get text #out");
  expect(reply.isError, reply.text).toBe(false);
  return reply.text.split("\n").at(-1)!;
}

describe("dialogs in agent tabs", () => {
  it("accepts an alert and dismisses a confirm or prompt by default, reporting each in the step", async () => {
    const { app } = await onPage();

    const alerted = await app.browser(`click ${ALERT}`);
    expect(alerted.text).toBe(`✓ click ${ALERT}\ndialog: alert "Saved!" — accepted`);
    expect(await out(app)).toBe("alert closed");

    const confirmed = await app.browser(`click ${CONFIRM}`);
    expect(confirmed.text).toMatch(/\ndialog: confirm "Delete it\?" — dismissed, by default\./);
    expect(await out(app)).toBe("confirm: false");

    const prompted = await app.browser(`click ${PROMPT}`);
    expect(prompted.text).toMatch(/\ndialog: prompt "Your name\?" — dismissed, by default\./);
    expect(await out(app)).toBe("prompt: null");
  });

  it("uses a queued answer for one dialog only, and never echoes a prompt's text", async () => {
    const { app, firefox } = await onPage();

    const accepted = await app.browser(`dialog accept\nclick ${CONFIRM}`);
    expect(accepted.text).toMatch(/\ndialog: confirm "Delete it\?" — accepted, as queued$/);
    expect(await out(app)).toBe("confirm: true");
    // Used once: the next one gets the default.
    await app.browser(`click ${CONFIRM}`);
    expect(await out(app)).toBe("confirm: false");

    const named = await app.browser(`dialog accept "Ada Lovelace"\nclick ${PROMPT}`);
    expect(named.text).toBe(
      `✓ dialog accept\nthe next dialog in tab ${/tab (\d+)/.exec(named.text)![1]} will be accepted, a prompt with the given text.\n` +
        `✓ click ${PROMPT}\ndialog: prompt "Your name?" — accepted, as queued`,
    );
    expect(await out(app)).toBe("prompt: Ada Lovelace");

    await app.browser(`dialog accept\nclick ${PROMPT}`);
    expect(await out(app)).toBe("prompt: Bob");

    await app.browser(`dialog dismiss\nclick ${ALERT}`);
    expect(await out(app)).toBe("alert closed");

    const popup = await firefox.openPopup();
    const log = await popup.waitForText(/dialog dismiss/);
    expect(log).toMatch(/dialog accept \(with text\) · qbf\.test · ok/);
    expect(log).not.toContain("Ada");
  });

  it("answers an alert a page opens while it loads, and reports it in the goto step", async () => {
    const { app, harness } = await onPage();
    const url = harness.siteUrl("qbf.test", "/dialogs/load.html");

    const reply = await app.browser(`goto ${url}\nget text h1`);

    expect(reply.text).toBe(`✓ goto ${url}\nWelcome\n${url}\ndialog: alert "Welcome!" — accepted\n✓ get text h1\nLoaded`);
  });

  it("leaves dialogs in the user's own tabs to the user", async () => {
    const { app, firefox, url } = await onPage();
    await firefox.openTab(url);

    await firefox.clickLink("Ask in this tab");

    // Firefox's own dialog waits for the user, who answers it.
    expect(await firefox.answerDialog(true)).toBe("Sure?");
    await expect.poll(async () => (await firefox.tabs()).find((t) => t.active)?.title).toBe("confirm: true");
    // The agent's tab still answers its own.
    expect((await app.browser(`click ${CONFIRM}`)).text).toMatch(/dismissed, by default/);
  });

  it("needs an agent tab for dialog", async () => {
    const { app, firefox, url } = await onPage();
    await firefox.openTab(url);
    const id = /tab (\d+)[^\n]*in front/.exec((await app.browser("tab list")).text)![1];

    const reply = await app.browser(`tab select ${id}\ndialog accept`);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/✗ step 2 of 2 failed: dialog accept\n.*agent tab/);
  });

  it.each([
    [
      "blocks the Site",
      async (popup: Popup) => {
        await popup.fill("Block a site", "qbf.test");
        await popup.click("Block");
        await popup.waitForText(/Blocked qbf\.test\./);
      },
      async (popup: Popup) => {
        await popup.click("Unblock qbf.test");
        await popup.waitForText(/^Blocked sites\n+None\./im);
      },
    ],
    ["revokes its Interact consent", (popup: Popup) => popup.click("Revoke Interact for qbf.test"), async () => {}],
  ])("takes back a queued answer once the user %s, also after they allow it again", async (_, takeAway, giveBack) => {
    const { app, firefox, url } = await onPage();
    expect((await app.browser("dialog accept")).isError).toBe(false);

    const popup = await firefox.openPopup();
    await takeAway(popup);
    await popup.waitForText(/Sites agents may act on\n+None\./i);

    // The user sets off the page's next dialog in the agent tab, which gets the default.
    await firefox.showTab(url);
    // Firefox takes a moment to draw the tab: until then the link is not there to click.
    await expect.poll(() => firefox.clickLink("Ask in this tab").then(() => "clicked", String)).toBe("clicked");
    await expect.poll(async () => (await firefox.tabs()).find((t) => t.active)?.title).toBe("confirm: false");

    await giveBack(await firefox.openPopup());
    expect((await app.browser(`click ${CONFIRM}`)).text).toMatch(/no Interact consent for qbf\.test/);
    const again = await firefox.openPopup();
    await again.click("Allow Interact always for qbf.test");
    await again.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
    expect((await app.browser(`click ${CONFIRM}`)).text).toMatch(/confirm "Delete it\?" — dismissed, by default/);
  });

  it("takes back only the answer of the Session whose grant the user revokes", async () => {
    const { app, firefox, harness, url } = await onPage();
    const popup = await firefox.openPopup();
    await popup.click("Revoke Interact for qbf.test");
    await popup.waitForText(/Sites agents may act on\n+None\./i);
    const other = await harness.connectApp("Other App");
    await other.browser(`goto ${url}`);
    for (const [asking, name] of [[app, "Test App"], [other, "Other App"]] as const) {
      expect((await asking.browser("dialog accept")).text).toMatch(/no Interact consent for qbf\.test/);
      const asked = await firefox.openPopup();
      await asked.click("Allow Interact this session for qbf.test");
      await asked.waitForText(new RegExp(`qbf\\.test · this session of ${name}`));
      expect((await asking.browser("dialog accept")).isError).toBe(false);
    }

    const listed = await firefox.openPopup();
    const session = /qbf\.test · this session of Test App \((s-[0-9a-f]{6})\)/.exec(await listed.text())?.[1];
    await listed.click(`Revoke Interact for qbf.test, session ${session}`);
    await expect.poll(() => listed.text()).not.toMatch(/this session of Test App/);

    expect((await other.browser(`click ${CONFIRM}`)).text).toMatch(/confirm "Delete it\?" — accepted, as queued/);
    expect((await app.browser(`click ${CONFIRM}`)).text).toMatch(/no Interact consent for qbf\.test/);
    const again = await firefox.openPopup();
    await again.click("Allow Interact this session for qbf.test");
    await again.waitForText(/this session of Test App/);
    expect((await app.browser(`click ${CONFIRM}`)).text).toMatch(/confirm "Delete it\?" — dismissed, by default/);
  });

  it("never gives an ended Session's answer to the next one, which takes over its tab", async () => {
    const { app, harness } = await onPage();
    expect((await app.browser("dialog accept")).isError).toBe(false);
    await app.close();

    const next = await harness.connectApp("Test App");
    await next.browser(`goto ${harness.siteUrl("qbf.test", "/nav/a.html")}`);
    const listed = (await next.browser("tab list")).text;
    const id = /tab (\d+) \(agent\): Dialogs/.exec(listed)?.[1];
    expect(id, listed).toBeDefined();

    expect((await next.browser(`tab select ${id}\nclick ${CONFIRM}`)).text).toMatch(/confirm "Delete it\?" — dismissed, by default/);
  });

  it("keeps an answer from a frame inside a frame the agent may not act in", async () => {
    const { app, harness } = await onPage();
    const ask = "getByRole('button', {name: 'Ask inside'})";
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/dialogs/nested.html")}`);
    await expect.poll(() => out(app)).toBe("inside is ready");

    expect((await app.browser(`dialog accept "Ada Lovelace"\nclick ${ask}`)).isError).toBe(false);
    await expect.poll(() => out(app)).toBe("inside: null");
  });

  it("answers dialogs of a page left open by an ended Session, once the App's next Session adopts its tab", async () => {
    const { app, harness } = await onPage();
    await app.close();

    const next = await harness.connectApp("Test App");
    await next.browser(`goto ${harness.siteUrl("qbf.test", "/nav/a.html")}`);
    const listed = (await next.browser("tab list")).text;
    const id = /tab (\d+) \(agent\): Dialogs/.exec(listed)?.[1];
    expect(id, listed).toBeDefined();

    const confirmed = await next.browser(`tab select ${id}\nclick ${CONFIRM}`);

    expect(confirmed.text).toMatch(/\ndialog: confirm "Delete it\?" — dismissed, by default\./);
    expect(await out(next)).toBe("confirm: false");
  });

  it("answers dialogs of a page that loaded while no Session was left, once the App's next Session adopts its tab", async () => {
    const { app, firefox, harness, url } = await onPage();
    await app.close();
    await (await firefox.openPopup()).waitForText(/Tabs agents left open/i);
    await firefox.showTab(url);
    // Firefox takes a moment to draw the tab: until then the link is not there to click.
    await expect.poll(() => firefox.clickLink("Load again").then(() => "clicked", String)).toBe("clicked");
    await expect.poll(async () => (await firefox.tabs()).map((t) => t.url)).toContain(`${url}?again`);

    const next = await harness.connectApp("Test App");
    await next.browser(`goto ${harness.siteUrl("qbf.test", "/nav/a.html")}`);
    const listed = (await next.browser("tab list")).text;
    const id = /tab (\d+) \(agent, in front\): Dialogs/.exec(listed)?.[1];
    expect(id, listed).toBeDefined();
    const confirmed = await next.browser(`tab select ${id}\nclick ${CONFIRM}`);

    expect(confirmed.text).toMatch(/\ndialog: confirm "Delete it\?" — dismissed, by default\./);
    expect(await out(next)).toBe("confirm: false");
  });
});
