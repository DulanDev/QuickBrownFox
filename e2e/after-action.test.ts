import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const TO_B = "getByRole('link', {name: 'To page B'})";
const TO_LOADING = "getByRole('link', {name: 'To a page that keeps loading'})";
const NEW_TAB = "getByRole('link', {name: 'Page B in a new tab'})";
const TO_DETAILS = "getByRole('link', {name: 'To the details'})";
const STAY = "getByRole('button', {name: 'Stay'})";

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

/** The Ref the Snapshot gives the line that matches `line`. */
function refOf(snapshot: string, line: RegExp): string {
  const found = snapshot.split("\n").find((l) => line.test(l));
  const ref = found && /\[ref=(\w+)\]/.exec(found)?.[1];
  if (!ref) throw new Error(`no Ref for ${line} in:\n${snapshot}`);
  return ref;
}

describe("after an action", () => {
  it("waits for the page a click loads, reports the navigation, and the next step reads the new page", async () => {
    const { app, harness } = await onPage();
    const b = harness.siteUrl("qbf.test", "/nav/b.html");

    const reply = await app.browser(`click ${TO_B}\nget title\nget text h1`);

    expect(reply).toEqual({
      text: `✓ click ${TO_B}\nnavigated to ${b}\n✓ get title\nPage B\n✓ get text h1\nPage B`,
      isError: false,
    });
  });

  it("fails the old page's Refs as gone after the navigation", async () => {
    const { app } = await onPage();
    const snapshot = (await app.browser("snapshot")).text;
    const link = refOf(snapshot, /link "To page B"/);
    const stay = refOf(snapshot, /button "Stay"/);

    expect((await app.browser(`click ${link}`)).isError).toBe(false);

    expect((await app.browser(`click ${stay}`)).text).toBe(`✗ click ${stay}\n${stay} is gone; take a new snapshot.`);
  });

  it("says the page is still loading when it has not loaded within the wait, and the call goes on", async () => {
    const { app, harness } = await onPage();
    const loading = harness.siteUrl("qbf.test", "/after/loading.html");

    const reply = await app.browser(`click ${TO_LOADING}\nget url`);

    expect(reply.isError, reply.text).toBe(false);
    expect(reply.text).toMatch(
      new RegExp(`^✓ click ${escape(TO_LOADING)}\\nnavigated to ${escape(loading)}: page still loading\\. [^\\n]+\\n✓ get url\\n${escape(loading)}$`),
    );
    // What has arrived of the new page can be read.
    expect((await app.browser("get text h1")).text).toBe("✓ get text h1\nStill loading");
  });

  it("does not wait for a load after a click that does not navigate", async () => {
    const { app } = await onPage();

    const started = Date.now();
    const reply = await app.browser(`click ${STAY}\nget text #status`);

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(reply).toEqual({ text: `✓ click ${STAY}\n✓ get text #status\nStay clicked`, isError: false });
  });

  it("reports a move within the page without waiting for a load", async () => {
    const { app, url } = await onPage();

    const reply = await app.browser(`click ${TO_DETAILS}`);

    expect(reply).toEqual({ text: `✓ click ${TO_DETAILS}\nnavigated to ${url}#details`, isError: false });
  });

  it("reports a tab that the click opened", async () => {
    const { app, firefox } = await onPage();
    const before = (await firefox.tabs()).length;

    const reply = await app.browser(`click ${NEW_TAB}`);

    expect(reply.isError, reply.text).toBe(false);
    expect(reply.text).toMatch(new RegExp(`^✓ click ${escape(NEW_TAB)}\\nopened tab \\d+`));
    await expect.poll(async () => (await firefox.tabs()).length).toBe(before + 1);
  });
});

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("tabs a click opens", () => {
  it("reports a tab that window.open opened", async () => {
    const { app, harness } = await onPage();
    const a = harness.siteUrl("qbf.test", "/nav/a.html");

    const reply = await app.browser(`click getByRole('button', {name: 'Open a window'})`);

    expect(reply.isError, reply.text).toBe(false);
    expect(reply.text).toMatch(new RegExp(`\\nopened tab \\d+[^\\n]*${escape(a)}$`));
  });
});

describe("help", () => {
  it("says what an action reports after it", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    const reply = await app.browser("help click");

    expect(reply.text).toMatch(/navigated to <url>/);
    expect(reply.text).toMatch(/page still\s+loading/);
    expect(reply.text).toMatch(/opened tab <id>/);
  });
});
