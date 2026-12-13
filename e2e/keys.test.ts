import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const FRUIT = "getByLabel('Fruit', {exact: true})";
const QUERY = "getByLabel('Query')";
const NOTES = "getByLabel('Notes')";

/** Text that must never show in any output, error or Audit log entry. */
const SECRET = "Sesame Open 77";

/** A paired App with Interact consent for qbf.test, its agent tab on a keys fixture page. */
async function onPage(page = "page.html"): Promise<{ app: App; firefox: Firefox }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", `/keys/${page}`)}`);
  expect((await app.browser("press Tab")).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  return { app, firefox };
}

/** The output of one step that should succeed, without its `✓` line. */
async function output(app: App, line: string): Promise<string> {
  const reply = await app.browser(line);
  expect(reply.isError, reply.text).toBe(false);
  return reply.text.split("\n").slice(1).join("\n");
}

const status = (app: App) => output(app, "get text #status");

describe("type", () => {
  it("types key by key, so an autocomplete shows its suggestions; arrows move through them and Escape closes them", async () => {
    const { app } = await onPage();

    expect(await app.browser(`type ${FRUIT} ap`)).toEqual({ text: `✓ type ${FRUIT}`, isError: false });
    expect(await output(app, "get text #fruit-keys")).toBe("keys: 2");
    expect(await output(app, "get count getByRole('option')")).toBe("2");

    // It types on from the end of what the field holds.
    const more = await app.browser(`type ${FRUIT} r`);
    expect(more.isError, more.text).toBe(false);
    expect(await output(app, `get value ${FRUIT}`)).toBe("apr");
    expect(await output(app, "get count getByRole('option')")).toBe("1");

    expect((await app.browser("press ArrowDown")).isError).toBe(false);
    expect(await status(app)).toBe("active: Apricot");
    expect((await app.browser(`press ${FRUIT} Escape`)).isError).toBe(false);
    expect(await status(app)).toBe("suggestions closed");
  });

  it("never shows the text in output, an error such as a stale Ref's, or the Audit log", async () => {
    const { app, firefox } = await onPage();

    const typed = await app.browser(`type ${NOTES} "${SECRET}"`);
    const malformed = await app.browser(`type ${NOTES} ${SECRET}`);
    const wrong = await app.browser(`type getByRole('button', {name: 'Menu'}) "${SECRET}"`);

    expect(typed).toEqual({ text: `✓ type ${NOTES}`, isError: false });
    expect(await output(app, `get value ${NOTES}`)).toBe(SECRET);
    expect(malformed.isError).toBe(true);
    expect(wrong.text).toMatch(/^✗ type getByRole\('button', \{name: 'Menu'\}\)\n.* is not a field you can type into/);
    for (const reply of [typed, malformed, wrong]) expect(reply.text).not.toMatch(/Sesame|Open 77/);

    const popup = await firefox.openPopup();
    const log = await popup.waitForText(/type getByRole\('button', \{name: 'Menu'\}\) · qbf\.test · failed/);
    expect(log).toContain(`type ${NOTES} · qbf.test · ok`);
    expect(log).not.toMatch(/Sesame|Open 77/);
  });
});

describe("press", () => {
  it("submits a text field's form with Enter, on the focused field or a target", async () => {
    const { app } = await onPage();

    expect(await app.browser(`type ${QUERY} cats\npress Enter`)).toEqual({ text: `✓ type ${QUERY}\n✓ press Enter`, isError: false });
    expect(await status(app)).toBe("searched for cats");

    await output(app, "fill getByLabel('Page') 2");
    expect((await app.browser(`press ${QUERY} Enter`)).text).toBe(`✓ press ${QUERY} Enter`);
    expect(await status(app)).toBe("searched for cats");
  });

  it("closes a menu that listens for Escape", async () => {
    const { app } = await onPage();

    await output(app, "click getByRole('button', {name: 'Menu'})");
    expect(await status(app)).toBe("menu open");
    expect((await app.browser("press Escape")).isError).toBe(false);
    expect(await status(app)).toBe("menu closed");
  });

  it("deletes with Backspace, moves the caret, and selects all with Control+a", async () => {
    const { app } = await onPage();

    await output(app, `type ${NOTES} abc\npress Backspace`);
    expect(await output(app, `get value ${NOTES}`)).toBe("ab");

    await output(app, `press Home\ntype ${NOTES} X`);
    expect(await output(app, `get value ${NOTES}`)).toBe("Xab");

    await output(app, `press ${NOTES} Control+a\npress Backspace`);
    expect(await output(app, `get value ${NOTES}`)).toBe("(empty)");
  });

  it("moves focus in tab order with Tab and Shift+Tab: tabindex first, shadow roots in, disabled, hidden and -1 skipped", async () => {
    const { app } = await onPage("tabs.html");
    const focus = async (line: string) => {
      await output(app, line);
      return status(app);
    };

    expect(await focus("press getByLabel('B') Tab")).toBe("focus: a");
    expect(await focus("press Tab")).toBe("focus: c");
    expect(await focus("press Tab")).toBe("focus: host (h)");
    expect(await focus("press Tab")).toBe("focus: g");
    expect(await focus("press Tab")).toBe("focus: b");
    expect(await focus("press Shift+Tab")).toBe("focus: g");
    expect(await focus("press Shift+Tab")).toBe("focus: host (h)");
    expect(await focus("press Shift+Tab")).toBe("focus: c");
  });

  it("fails on an unknown key name before any step runs", async () => {
    const { app } = await onPage();

    const reply = await app.browser(`type ${QUERY} cats\npress Foo`);

    expect(reply).toEqual({
      text: '✗ line 2 of 2 is malformed: press\npress: unknown key "Foo". Run `help press` for the key names.\nNo steps ran.',
      isError: true,
    });
    expect(await output(app, `get value ${QUERY}`)).toBe("(empty)");
  });
});
