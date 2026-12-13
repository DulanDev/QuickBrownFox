import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A paired App, its agent tab on the scroll fixture on qbf.test, with no consent yet. */
async function onPage(): Promise<{ app: App; firefox: Firefox; url: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = harness.siteUrl("qbf.test", "/scroll/page.html");
  await app.browser(`goto ${url}`);
  return { app, firefox, url };
}

/** Have the user allow what the last refused step asked for in the popup: Read, or Interact always. */
async function allow(firefox: Firefox, level: "read" | "interact"): Promise<void> {
  const popup = await firefox.openPopup();
  if (level === "read") {
    await popup.waitForText(/Test App asks to read qbf\.test/);
    await popup.click("Allow Read for qbf.test");
    await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  } else {
    await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
    await popup.click("Allow Interact always for qbf.test");
    await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  }
}

/** A paired App with Interact consent for qbf.test, its agent tab on the scroll fixture. */
async function withInteract(): Promise<{ app: App; firefox: Firefox; url: string }> {
  const page = await onPage();
  expect((await page.app.browser("scroll down")).text).toMatch(/no Interact consent for qbf\.test/);
  await allow(page.firefox, "interact");
  return page;
}

/** A step's output, without its ✓ line. */
async function output(app: App, step: string): Promise<string> {
  const reply = await app.browser(step);
  expect(reply.isError, reply.text).toBe(false);
  return reply.text.replace(/^✓ [^\n]*\n?/, "");
}

describe("consent", () => {
  it("lets wait read under Read consent, and scroll act only under Interact consent, in an agent tab", async () => {
    const { app, firefox, url } = await onPage();

    expect((await app.browser('wait --text "Item 1"')).text).toMatch(/no Read consent for qbf\.test/);
    await allow(firefox, "read");
    expect((await app.browser('wait --text "Item 1"')).isError).toBe(false);
    expect((await app.browser("wait #items")).isError).toBe(false);

    expect((await app.browser("scroll down")).text).toMatch(/no Interact consent for qbf\.test/);
    expect((await app.browser("scroll #box down")).text).toMatch(/no Interact consent for qbf\.test/);
    await allow(firefox, "interact");
    expect((await app.browser("scroll down")).isError).toBe(false);

    // A user tab can be waited on, but never scrolled.
    await firefox.openTab(url);
    const list = await app.browser("tab list");
    const userTab = /tab (\d+) \(in front\): Scroll/.exec(list.text)?.[1];
    expect(userTab, list.text).toBeDefined();
    expect((await app.browser(`tab select ${userTab}\nwait --text "Item 2"`)).isError).toBe(false);
    for (const step of ["scroll down", "scroll #box"]) {
      const reply = await app.browser(step);
      expect(reply.isError).toBe(true);
      expect(reply.text).toMatch(/this tab is not one of this Session's agent tabs, so QuickBrownFox will not act on it\./);
    }
  });
});

describe("scroll", () => {
  it("scrolls the page down a page at a time, so the lazy list loads more items", async () => {
    const { app } = await withInteract();
    expect(await output(app, "get count li")).toBe("20");

    const first = await output(app, "scroll down");
    expect(first).toMatch(/^moved down \d[\d,]* px: at \d[\d,]* of \d[\d,]* px\.$/);
    // Down to the end of the list, whose end then loads the next 20 items.
    await app.browser("scroll down\nscroll down\nscroll down\nscroll down");
    expect(await output(app, 'wait --text "Item 21"')).toMatch(/^showed after \d+\.\d s$/);
    expect(await output(app, "get count li")).toBe("40");

    const up = await output(app, "scroll up 100");
    expect(up).toMatch(/^moved up 100 px: at \d[\d,]* of \d[\d,]* px\.$/);
  });

  it("scrolls inside a scrolling box, and an element into view", async () => {
    const { app } = await withInteract();

    expect(await output(app, "scroll #box down")).toBe("moved down 180 px: at 180 of 800 px.");
    // A line in the box scrolls the box around it.
    expect(await output(app, "scroll getByText('Line 2', {exact: true}) down 50")).toBe("moved down 50 px: at 230 of 800 px.");
    expect(await output(app, "scroll #box up")).toBe("moved up 180 px: at 50 of 800 px.");

    expect(await app.browser("scroll #box-end")).toEqual({ text: "✓ scroll #box-end", isError: false });
    expect(await output(app, "scroll #box down")).toBe("already at the bottom: 800 px in all.");

    const flat = await app.browser("scroll #status down");
    expect(flat.isError).toBe(true);
    expect(flat.text).toMatch(/#status can't be scrolled, and nor can any box around it/);
  });

  it("scrolls an app shell whose body scrolls on its own", async () => {
    const { app } = await withInteract();
    await app.browser(`goto ${harness!.siteUrl("qbf.test", "/scroll/shell.html")}`);
    expect(await output(app, "scroll down 500")).toMatch(/^moved down 500 px: at 500 of \d[\d,]* px\.$/);
  });
});

describe("wait", () => {
  it("returns as soon as the text or the element shows", async () => {
    const { app } = await withInteract();

    let started = Date.now();
    const text = await app.browser(`click #later\nwait --text "arrived at LAST"`);
    expect(text.isError, text.text).toBe(false);
    expect(text.text).toMatch(/showed after \d+\.\d s$/);
    expect(Date.now() - started).toBeLessThan(8_000);

    await app.browser("reload");
    expect((await app.browser("wait #late --timeout 0")).text).toMatch(/TIMEOUT|did not show/);
    started = Date.now();
    const element = await app.browser("click #later\nwait #late");
    expect(element.isError, element.text).toBe(false);
    expect(element.text).toMatch(/showed after \d+\.\d s$/);
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it("fails with TIMEOUT after its limit when nothing shows, and waits a plain time", async () => {
    const { app } = await withInteract();

    let started = Date.now();
    const never = await app.browser('wait --text "Never there" --timeout 1500');
    let waited = Date.now() - started;
    expect(never).toEqual({
      text:
        '✗ wait --text "Never there" --timeout 1500\nwaited 1.5 s, but the text "Never there" did not show on the page. ' +
        "Run `snapshot` to see what it shows now. A background tab loads lazy content slowly: `scroll down` first may help.",
      isError: true,
    });
    expect(waited).toBeGreaterThanOrEqual(1_500);
    expect(waited).toBeLessThan(5_000);

    const missing = await app.browser("wait getByRole('dialog') --timeout 1000");
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(new RegExp(`waited 1 s, but ${escape("getByRole('dialog')")} did not show on the page`));

    started = Date.now();
    expect(await app.browser("wait 300")).toEqual({ text: "✓ wait 300", isError: false });
    waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(300);
  });
});
