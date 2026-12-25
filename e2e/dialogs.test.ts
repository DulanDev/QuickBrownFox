import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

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
