import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const COLOUR = "getByLabel('Colour')";
const TOPPINGS = "getByLabel('Toppings')";
const TERMS = "getByRole('checkbox', {name: 'Terms'})";
const SMALL = "getByRole('radio', {name: 'Small'})";
const LARGE = "getByRole('radio', {name: 'Large'})";
const REMEMBER = "getByRole('checkbox', {name: 'Remember me'})";
const DARK = "getByRole('switch', {name: 'Dark mode'})";
const NEWS = "getByRole('checkbox', {name: 'Newsletter'})";

/** A paired App with Interact consent for qbf.test, its agent tab on the controls fixture. */
async function onPage(): Promise<App> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/controls/page.html")}`);
  expect((await app.browser("click getByRole('button', {name: 'Go'})")).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  return app;
}

/** The output of one step that should succeed, without its `✓` line. */
async function output(app: App, line: string): Promise<string> {
  const reply = await app.browser(line);
  expect(reply.isError, reply.text).toBe(false);
  return reply.text.split("\n").slice(1).join("\n");
}

const status = (app: App) => output(app, "get text #status");

describe("select", () => {
  it("chooses an option by label and by value, firing input and change; get value shows it", async () => {
    const app = await onPage();

    expect((await app.browser(`select ${COLOUR} Green`)).text).toBe(`✓ select ${COLOUR} Green`);
    expect(await status(app)).toBe("colour input g; colour change g");
    expect(await output(app, `get value ${COLOUR}`)).toBe("Green");

    expect((await app.browser(`select ${COLOUR} b`)).text).toBe(`✓ select ${COLOUR} b`);
    expect(await output(app, `get value ${COLOUR}`)).toBe("Blue");

    // Choosing what is already chosen fires nothing, as a user's choice wouldn't.
    expect((await app.browser(`select ${COLOUR} Blue`)).isError).toBe(false);
    expect(await status(app)).toBe("colour input g; colour change g; colour input b; colour change b");
  });

  it("chooses several options in a multi-select, and refuses several on a single select", async () => {
    const app = await onPage();

    expect((await app.browser(`select ${TOPPINGS} Cheese ham`)).text).toBe(`✓ select ${TOPPINGS} Cheese ham`);
    expect(await status(app)).toBe("toppings Cheese,ham");
    expect(await output(app, `get value ${TOPPINGS}`)).toBe("Cheese\nHam");

    const single = await app.browser(`select ${COLOUR} Red Blue`);
    expect(single).toEqual({ text: `✗ select ${COLOUR} Red Blue\n${COLOUR} takes only one option: it is not a multi-select.`, isError: true });
    expect(await output(app, `get value ${COLOUR}`)).toBe("Red");
  });

  it("fails on an option that does not exist or is disabled, listing the options", async () => {
    const app = await onPage();

    const reply = await app.browser(`select ${COLOUR} Purple`);

    expect(reply).toEqual({
      text:
        `✗ select ${COLOUR} Purple\n${COLOUR} has no option "Purple". Name options by value or label. Its options:\n` +
        '  "Red"\n  "Green"\n  "Blue"',
      isError: true,
    });
    expect((await app.browser(`select ${COLOUR} "Sold out"`)).text).toMatch(/has no option "Sold out"/);
    expect((await app.browser("select getByRole('button', {name: 'Go'}) Red")).text).toMatch(/is not a <select>/);
    expect(await status(app)).toBe("Nothing yet");
  });
});

describe("check and uncheck", () => {
  it("set a native checkbox, a radio, an ARIA checkbox, a switch and a styled checkbox with a hidden input", async () => {
    const app = await onPage();

    const reply = await app.browser([`check ${TERMS}`, `check ${LARGE}`, `check ${REMEMBER}`, `uncheck ${DARK}`, `check ${NEWS}`].join("\n"));

    expect(reply.isError, reply.text).toBe(false);
    expect(await status(app)).toBe("terms true; size large; remember true; dark false; news true");
    expect(await output(app, `get value ${TERMS}`)).toBe("checked");
    expect(await output(app, `get value ${SMALL}`)).toBe("unchecked");
    expect(await output(app, `get value ${LARGE}`)).toBe("checked");
    expect(await output(app, `get value ${REMEMBER}`)).toBe("checked");
    expect(await output(app, `get value ${DARK}`)).toBe("unchecked");
    expect(await output(app, `get value ${NEWS}`)).toBe("checked");

    const back = await app.browser([`uncheck ${TERMS}`, `uncheck ${REMEMBER}`, `uncheck ${NEWS}`].join("\n"));
    expect(back.isError, back.text).toBe(false);
    expect(await output(app, `get value ${TERMS}`)).toBe("unchecked");
    expect(await output(app, `get value ${REMEMBER}`)).toBe("unchecked");
    expect(await output(app, `get value ${NEWS}`)).toBe("unchecked");
  });

  it("waits a moment for a widget that shows its new state after the click", async () => {
    const app = await onPage();
    const alerts = "getByRole('switch', {name: 'Alerts'})";

    expect((await app.browser(`check ${alerts}`)).text).toBe(`✓ check ${alerts}`);
    expect(await output(app, `get value ${alerts}`)).toBe("checked");
    expect(await status(app)).toBe("alerts true");
  });

  it("changes nothing and succeeds when the control is already in that state", async () => {
    const app = await onPage();

    const reply = await app.browser([`check ${SMALL}`, `check ${DARK}`, `uncheck ${TERMS}`].join("\n"));

    expect(reply.text).toBe(`✓ check ${SMALL}\n✓ check ${DARK}\n✓ uncheck ${TERMS}`);
    expect(await status(app)).toBe("Nothing yet");
  });

  it("refuses to uncheck a radio, and to check what is not checkable", async () => {
    const app = await onPage();

    expect((await app.browser(`uncheck ${SMALL}`)).text).toMatch(/is a radio button: it can't be unchecked by clicking it/);
    expect((await app.browser("check getByRole('button', {name: 'Go'})")).text).toMatch(/is not a checkbox, radio or switch/);
    expect(await output(app, `get value ${SMALL}`)).toBe("checked");
  });

  it("help documents select, check and uncheck", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    expect(await output(app, "help select")).toMatch(/^Usage: select <target> <option>\.\.\.\n\nChoose options in a <select>, by value or label\./);
    expect(await output(app, "help select")).toMatch(/lists the options/);
    expect(await output(app, "help check")).toMatch(/^Usage: check <target>\n\nCheck a checkbox, radio or switch/);
    expect(await output(app, "help check")).toMatch(/does nothing and succeeds/);
    expect(await output(app, "help check")).toMatch(/through its label/);
    expect(await output(app, "help uncheck")).toMatch(/^Usage: uncheck <target>\n\nUncheck a checkbox or switch/);
    expect(await output(app, "help uncheck")).toMatch(/A radio can't be\s+unchecked/);
    const list = await output(app, "help");
    for (const name of ["select", "check", "uncheck"]) expect(list).toMatch(new RegExp(`\\n {2}${name} +\\S`));
  });
});
