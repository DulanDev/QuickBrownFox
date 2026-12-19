import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const text = (name: string) => `getByText('${name}')`;
const item = (name: string) => `getByText('${name}', {exact: true})`;
const column = (name: string) => `getByRole('region', {name: '${name}'})`;

const NO_INTERACT =
  "no Interact consent for qbf.test. Ask the user to allow it: they click the QuickBrownFox button " +
  "in the Firefox toolbar and choose Allow Interact for qbf.test. Then try again.";

/** A paired App, its agent tab on a drag fixture on qbf.test. */
async function onPage(page: string): Promise<{ app: App; firefox: Firefox; url: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = harness.siteUrl("qbf.test", `/drag/${page}`);
  await app.browser(`goto ${url}`);
  return { app, firefox, url };
}

/** A drag fails for want of Interact consent and raises a request; the user allows it always. */
async function allowInteract(app: App, firefox: Firefox): Promise<void> {
  const reply = await app.browser("drag #status #status");
  expect(reply).toEqual({ text: `✗ drag #status #status\n${NO_INTERACT}`, isError: true });
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
}

/** The text of the element the target names. */
async function textOf(app: App, target: string): Promise<string> {
  const reply = await app.browser(`get text ${target}`);
  expect(reply.isError, reply.text).toBe(false);
  return reply.text.replace(/^✓ get text [^\n]*\n/, "");
}

describe("drag", () => {
  it("moves a card to another column on a board that uses HTML drag and drop only, with one shared DataTransfer", async () => {
    const { app, firefox } = await onPage("board.html");
    await allowInteract(app, firefox);

    const reply = await app.browser(`drag ${text("Write the spec")} ${column("Done")}`);

    expect(reply).toEqual({ text: `✓ drag ${text("Write the spec")} ${column("Done")}`, isError: false });
    expect(await textOf(app, "#status")).toBe("Moved Write the spec to Done");
    expect(await textOf(app, "#effect")).toBe("Drag ended: move");
    expect(await textOf(app, "#done")).toMatch(/Write the spec/);
    expect(await textOf(app, "#todo")).not.toMatch(/Write the spec/);
  });

  it("scrolls a drop target far down the page into view", async () => {
    const { app, firefox } = await onPage("board.html");
    await allowInteract(app, firefox);
    const later = "#later";

    const reply = await app.browser(`drag ${text("Test the drag")} ${later}`);

    expect(reply).toEqual({ text: `✓ drag ${text("Test the drag")} ${later}`, isError: false });
    expect(await textOf(app, "#status")).toBe("Moved Test the drag to Later");
  });

  it("reorders a list sorted with pointer events only, without starting an HTML drag", async () => {
    const { app, firefox } = await onPage("list.html");
    await allowInteract(app, firefox);

    expect((await app.browser(`drag ${item("Alpha")} ${item("Charlie")}`)).isError).toBe(false);
    expect(await textOf(app, "#status")).toBe("Order: Bravo, Charlie, Alpha, Delta");

    const second = await app.browser(`drag ${item("Delta")} ${item("Bravo")}`);
    expect(second.isError, second.text).toBe(false);
    expect(await textOf(app, "#status")).toBe("Order: Delta, Bravo, Charlie, Alpha");
  });

  it("fails on a hidden, disabled or covered source or target, naming the end at fault, and moves nothing", async () => {
    const { app, firefox } = await onPage("board.html");
    await allowInteract(app, firefox);

    const found = (await app.browser('find "Vanishing card"')).text;
    // Not the button that hides it, which find matches too.
    const ghost = /\[ref=(\w+)\]: Vanishing card/.exec(found)?.[1];
    expect(ghost, found).toBeDefined();
    await app.browser("click #hide");
    const hidden = await app.browser(`drag ${ghost} ${column("Done")}`);
    expect(hidden.isError).toBe(true);
    expect(hidden.text).toMatch(new RegExp(`^✗ drag [^\\n]*\\n${ghost} is not visible: waited 3 s`));

    const disabled = await app.browser(`drag ${text("Locked card")} ${column("Done")}`);
    expect(disabled.text).toMatch(new RegExp(`\\n${escape(text("Locked card"))} is disabled: waited 3 s`));

    const covered = await app.browser(`drag ${text("Write the spec")} ${column("Archive")}`);
    expect(covered.text).toMatch(new RegExp(`\\n${escape(column("Archive"))} is covered by div "Archive closed", which would get the pointer instead\\.`));

    const coveredSource = await app.browser(`drag ${column("Archive")} ${column("Done")}`);
    expect(coveredSource.text).toMatch(new RegExp(`\\n${escape(column("Archive"))} is covered by div "Archive closed"`));
    expect(await textOf(app, "#status")).toBe("Nothing moved");
    expect(await textOf(app, "#effect")).toBe("No drag ended");
  });

  it("never drags in a user tab, and is written to the Audit log", async () => {
    const { app, firefox, url } = await onPage("board.html");
    await allowInteract(app, firefox);
    expect((await app.browser(`drag ${text("Write the spec")} ${column("Doing")}`)).isError).toBe(false);
    await firefox.openTab(url);
    const list = await app.browser("tab list");
    const userTab = /tab (\d+) \(in front\): Board/.exec(list.text)?.[1];
    expect(userTab, list.text).toBeDefined();

    const reply = await app.browser(`tab select ${userTab}\ndrag ${text("Write the spec")} ${column("Done")}`);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/this tab is not one of this Session's agent tabs, so QuickBrownFox will not act on it\./);
    const audit = await (await firefox.openPopup()).waitForText(/drag getByText\('Write the spec'\) getByRole\('region', \{name: 'Doing'\}\) · qbf\.test · ok/);
    expect(audit).toMatch(/drag #status #status · qbf\.test · refused: no Interact consent for qbf\.test\./);
  });

  it("help drag documents the command, and that UIs needing trusted input won't respond", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    const reply = await app.browser("help drag");

    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/^✓ help drag\nUsage: drag <source> <target>\n\nDrag one element onto another/);
    expect(reply.text).toMatch(/DataTransfer/);
    expect(reply.text).toMatch(/trusted input/);
    expect(reply.text).toMatch(/agent tabs/);
    expect(reply.text).toMatch(/Interact consent/);
    expect((await app.browser("help")).text).toMatch(/\n {2}drag +Drag one element onto another/);
  });
});
