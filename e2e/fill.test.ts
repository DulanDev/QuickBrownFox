import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const NAME = "getByLabel('Name')";
const MESSAGE = "getByLabel('Message')";
const EDITOR = "getByRole('textbox', {name: 'Editor'})";
const SEARCH = "getByLabel('Search')";

/** Text that must never show in any output, error or Audit log entry. */
const SECRET = "Sesame Open 77";

/** A paired App with Interact consent for qbf.test, its agent tab on the fill fixture. */
async function onPage(): Promise<{ app: App; firefox: Firefox }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/fill/page.html")}`);
  expect((await app.browser(`fill ${NAME} x`)).text).toMatch(/no Interact consent for qbf\.test/);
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

describe("fill", () => {
  it("sets a controlled input so that its framework sees the new value, and never echoes the text", async () => {
    const { app } = await onPage();

    expect(await app.browser(`fill ${NAME} "Jane Doe"`)).toEqual({ text: `✓ fill ${NAME}`, isError: false });
    expect(await output(app, "get text #name-state")).toBe("name state: Jane Doe");
    expect(await output(app, `get value ${NAME}`)).toBe("Jane Doe");

    expect((await app.browser(`fill ${NAME} ""`)).isError).toBe(false);
    expect(await output(app, "get text #name-state")).toBe("name state: (empty)");
  });

  it("sets a textarea's text and a contenteditable editor's, with the events typing makes", async () => {
    const { app } = await onPage();

    expect((await app.browser(`fill ${MESSAGE} "new words"\nfill ${EDITOR} "plain words"`)).text).toBe(`✓ fill ${MESSAGE}\n✓ fill ${EDITOR}`);

    expect(await output(app, `get value ${MESSAGE}`)).toBe("new words");
    expect(await output(app, `get text ${EDITOR}`)).toBe("plain words");
    expect(await output(app, "get text #status")).toBe(
      "message beforeinput insertText; message input insertText; message change; editor beforeinput insertText; editor input insertText",
    );
  });

  it("submits the form with --submit, as Enter would, and the URL it goes to hides the text", async () => {
    const { app } = await onPage();

    const searched = await app.browser(`fill ${SEARCH} "${SECRET}" --submit`);

    expect(searched).toEqual({
      text: `✓ fill ${SEARCH} --submit\nnavigated to ${harness!.siteUrl("qbf.test", "/fill/result.html")}?q=***&page=1`,
      isError: false,
    });
  });

  it("submits a form without a button that has one field, and says when Enter would submit nothing", async () => {
    const { app } = await onPage();

    expect((await app.browser("fill getByLabel('Quick') hello --submit")).isError).toBe(false);
    expect(await output(app, "get text #status")).toBe("quick submitted with text");

    const pair = await app.browser("fill getByLabel('First') Ada --submit");
    expect(pair).toEqual({
      text:
        "✗ fill getByLabel('First') --submit\ngetByLabel('First') was filled, but its form has no submit button and more than one field, " +
        "so pressing Enter in it submits nothing. Click the form's own control to send it.",
      isError: true,
    });
    expect(await output(app, "get value getByLabel('First')")).toBe("Ada");
    expect(await output(app, "get text #status")).toBe("quick submitted with text");
  });

  it("fails clearly on what can't be typed into, without echoing the text", async () => {
    const { app } = await onPage();

    const go = await app.browser(`fill getByRole('button', {name: 'Go'}) "${SECRET}"`);
    const agree = await app.browser(`fill getByLabel('Agree') "${SECRET}"`);
    const code = await app.browser(`fill getByLabel('Code') "${SECRET}"`);
    const age = await app.browser(`fill getByLabel('Age', {exact: true}) "${SECRET}"`);

    expect(go.text).toBe(
      "✗ fill getByRole('button', {name: 'Go'})\ngetByRole('button', {name: 'Go'}) is not a field you can type into: fill works on text " +
        "inputs, textareas and contenteditable editors. Use `select` for a <select>, and `check` for a checkbox or radio.",
    );
    expect(agree.text).toMatch(/^✗ fill getByLabel\('Agree'\)\ngetByLabel\('Agree'\) is not a field you can type into/);
    expect(code.text).toBe("✗ fill getByLabel('Code')\ngetByLabel('Code') is read-only: the page doesn't let a user type into it.");
    expect(age.text).toBe(
      "✗ fill getByLabel('Age', {exact: true})\ngetByLabel('Age', {exact: true}) is a number field, and does not take that text. Give it a number, such as 42 or -1.5.",
    );
    expect(await output(app, "get value getByLabel('Code')")).toBe("ABC");
    for (const reply of [go, agree, code, age]) expect(reply.isError).toBe(true);
  });

  it("never shows the text in an error, such as a stale Ref's, or in the Audit log", async () => {
    const { app, firefox } = await onPage();

    const snapshot = await output(app, "snapshot -i");
    const [, ref] = snapshot.match(/textbox "Name" \[ref=(e\d+)\]/) ?? [];
    expect(ref, snapshot).toBeDefined();
    await output(app, "click getByRole('button', {name: 'Remove name'})");

    const stale = await app.browser(`fill ${ref} "${SECRET}"`);
    const malformed = await app.browser(`fill ${ref} ${SECRET}`);
    const filled = await app.browser(`fill ${MESSAGE} "${SECRET}"`);

    expect(stale).toEqual({ text: `✗ fill ${ref}\n${ref} is gone; take a new snapshot.`, isError: true });
    expect(malformed.isError).toBe(true);
    expect(filled.text).toBe(`✓ fill ${MESSAGE}`);
    for (const reply of [stale, malformed, filled]) expect(reply.text).not.toMatch(/Sesame|Open|77/);

    const popup = await firefox.openPopup();
    const log = await popup.waitForText(new RegExp(`fill ${MESSAGE.replace(/[()']/g, "\\$&")} · qbf\\.test · ok`));
    expect(log).toContain(`fill ${ref} · qbf.test · failed: ${ref} is gone; take a new snapshot.`);
    expect(log).not.toMatch(/Sesame|Open 77/);
  });
});
