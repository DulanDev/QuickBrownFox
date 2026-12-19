import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/**
 * A paired App on a fixture page with Read consent for qbf.test. It asks for
 * consent with `get count`, not `snapshot`, so the Session holds no Refs yet.
 */
async function onPage(path = "/locators/page.html"): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", path)}`);
  const asked = await app.browser("get count getByText('Draft')");
  expect(asked).toEqual({
    isError: true,
    text:
      "✗ get count getByText('Draft')\nno Read consent for qbf.test. Ask the user to allow it: they click the QuickBrownFox button " +
      "in the Firefox toolbar and choose Allow Read for qbf.test. Then try again.",
  });
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  return { app, firefox, harness };
}

/** Each step's output, without its `✓` line. */
const outputs = (text: string) => text.split(/^✓ .*$/m).slice(1).map((s) => s.trim());

describe("locator targets", () => {
  it("get text and get value find the element by each locator kind and by CSS", async () => {
    const { app } = await onPage();

    const reply = await app.browser(
      [
        "get text getByRole('heading', {name: 'drafts'})",
        "get value getByLabel('Find a draft')",
        "get value getByLabel(\"tag\")",
        "get value getByLabel('Notes')",
        "get value getByPlaceholder('search DRAFTS')",
        "get text getByText('Welcome back')",
        "get text getByText('Ada')",
        "get value #q",
        "get text 'ul.drafts li:first-child a'",
        "get count getByRole('button', {name: 'Go'})",
      ].join("\n"),
    );

    expect(reply.isError).toBe(false);
    expect(outputs(reply.text)).toEqual([
      "Your drafts",
      "engines",
      "(empty)",
      "Remember the gears",
      "engines",
      "Welcome back, Ada.",
      "Ada",
      "engines",
      "Draft one",
      "1",
    ]);
  });

  it("hidden elements never match", async () => {
    const { app } = await onPage();

    const reply = await app.browser(
      [
        "get count getByRole('button', {name: 'Save'})",
        "get count getByText('Save')",
        "get count button",
        "get count getByText('Save hidden')",
        "get count getByText('Save unseen')",
        "get count getByText('Save invisible')",
        "get count 'input[type=hidden]'",
        "get count '[aria-hidden=true]'",
      ].join("\n"),
    );

    expect(outputs(reply.text)).toEqual(["2", "2", "2", "0", "0", "0", "0", "0"]);
  });

  it("{exact: true} matches the whole name or text, case included", async () => {
    const { app } = await onPage();

    const reply = await app.browser(
      [
        "get count getByRole('button', {name: 'Save', exact: true})",
        "get count getByRole('button', {name: 'save', exact: true})",
        "get text getByRole('button', {name: 'Save', exact: true})",
        "get count getByText('Draft one', {exact: true})",
        "get count getByText('draft one', {exact: true})",
        "get count getByText('Draft', {exact: true})",
        "get count getByLabel('Find', {exact: true})",
      ].join("\n"),
    );

    expect(outputs(reply.text)).toEqual(["1", "0", "Save", "1", "0", "0", "0"]);
  });

  it("a target that matches nothing fails and suggests a snapshot", async () => {
    const { app } = await onPage();

    expect(await app.browser("get text getByRole('button', {name: 'Delete'})")).toEqual({
      isError: true,
      text:
        "✗ get text getByRole('button', {name: 'Delete'})\n" +
        "nothing matches getByRole('button', {name: 'Delete'}). Run `snapshot` to see the elements on the page.",
    });
    const css = await app.browser("get value .missing\nget url");
    expect(css.text).toBe(
      "✗ step 1 of 2 failed: get value .missing\nnothing matches .missing. Run `snapshot` to see the elements on the page.\n1 later step did not run.",
    );
  });

  it("several matches fail and list them with their Refs, capped, and the agent can use one of the Refs", async () => {
    const { app } = await onPage();

    const several = await app.browser("get text getByRole('link', {name: 'Draft'})");

    const names = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
    expect(several).toEqual({
      isError: true,
      text: [
        "✗ get text getByRole('link', {name: 'Draft'})",
        "getByRole('link', {name: 'Draft'}) matches 12 elements. Name the one you mean by its Ref, or make the target more precise:",
        ...names.map((n, i) => `- link "Draft ${n}" [ref=e${i + 1}]`),
        "[2 more not shown]",
      ].join("\n"),
    });
    // The Session took no snapshot, yet the listed Refs are its own now.
    expect(await app.browser("get text e2")).toEqual({ isError: false, text: "✓ get text e2\nDraft two" });

    // An element with no name shows its text instead.
    const items = await app.browser("get text 'ul.drafts li'");
    expect(items.text).toMatch(/^- listitem \[ref=e\d+\]: Draft one$/m);
    expect(items.text).toMatch(/\n\[2 more not shown\]$/);
  });

  it("several matches use the same Refs as the Snapshot", async () => {
    const { app } = await onPage();
    const snapshot = await app.browser("snapshot -i");
    const save = /button "Save" \[ref=(e\d+)\]/.exec(snapshot.text)![1];
    const draft = /button "Save draft" \[ref=(e\d+)\]/.exec(snapshot.text)![1];

    const several = await app.browser("get text getByText('save')");

    expect(several.text).toContain(`- button "Save" [ref=${save}]\n- button "Save draft" [ref=${draft}]`);
  });

  it("get count returns how many elements match, 0 included", async () => {
    const { app } = await onPage();

    const reply = await app.browser(
      ["get count getByRole('link')", "get count getByRole('link', {name: 'Draft t'})", "get count li", "get count getByText('Nobody')"].join("\n"),
    );

    expect(reply.isError).toBe(false);
    expect(outputs(reply.text)).toEqual(["12", "4", "12", "0"]);
  });

  it("a locator built from a Snapshot line finds that line's element", async () => {
    const { app } = await onPage("/snapshot/form.html");
    const snapshot = await app.browser("snapshot -i");
    const lines = [...snapshot.text.matchAll(/- (\w+) "([^"]+)"[^\n]*\[ref=(e\d+)\]/g)];
    expect(lines.length).toBeGreaterThanOrEqual(12);

    for (const [line, role, name, ref] of lines) {
      const locator = `getByRole('${role}', {name: '${name}', exact: true})`;
      const reply = await app.browser(`get count ${locator}\nget text ${locator}\nget text ${ref}`);
      expect(reply.isError, line).toBe(false);
      const [count, byLocator, byRef] = outputs(reply.text);
      expect(count, line).toBe("1");
      expect(byLocator, line).toBe(byRef);
    }

    // The fixture's hidden button is not in the Snapshot, and no locator finds it.
    const hidden = await app.browser("get count getByRole('button', {name: 'Hidden'})\nget count getByText('Hidden button')\nget count 'div[hidden] button'");
    expect(outputs(hidden.text)).toEqual(["0", "0", "0"]);
  });

  it("a malformed locator fails the whole call before any step runs", async () => {
    const { app, harness } = await onPage();

    for (const target of ["getByRole('buton')", "getByText('a', {exakt: true})", "getByText('unclosed)", "'div['"]) {
      const reply = await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/other.html")}\nget text ${target}`);
      expect(reply.isError, target).toBe(true);
      expect(reply.text, target).toMatch(/^✗ line 2 of 2 is malformed: get\n/);
      expect(reply.text, target).toMatch(/No steps ran\.$/);
    }
    // The goto on line 1 never ran.
    expect(await app.browser("get title")).toEqual({ isError: false, text: "✓ get title\nLocators" });
  });

  it("help targets documents every kind of target, and get count is in the audit log", async () => {
    const { app, firefox } = await onPage();

    const help = await app.browser("help targets\nhelp get");
    expect(help.text).toContain("getByPlaceholder('Search')");
    expect(help.text).toContain("Run `help targets` for the ways to name an element.");

    await app.browser("get count getByLabel('Find a draft')");
    const popup = await firefox.openPopup();
    await popup.waitForText(/get count getByLabel\('Find a draft'\)/);
  });
});
