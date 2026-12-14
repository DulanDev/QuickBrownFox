/**
 * Phase 3's acceptance: the easy eval tasks. Each test does a whole task the
 * way an agent would, through the `browser` tool alone, from `goto` to
 * checking the result: fill a framework form, keep a to-do list, sign in,
 * search and page through results, and work a modal.
 */
import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type BrowserReply, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/**
 * A paired App whose agent tab shows a task page on qbf.test. The user allows
 * Interact there when the agent's first action asks for it.
 */
async function startTask(page: string): Promise<{ app: App; firefox: Firefox; url: (path: string) => string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = (path: string) => harness!.siteUrl("qbf.test", `/tasks/${path}`);
  expect(await app.browser(`goto ${url(page)}`)).toMatchObject({ isError: false });
  // Interact covers Read too.
  expect((await app.browser("click h1")).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  return { app, firefox, url };
}

/** Runs command lines that should all succeed, and returns the reply. */
async function run(app: App, commands: string): Promise<BrowserReply> {
  const reply = await app.browser(commands);
  expect(reply.isError, reply.text).toBe(false);
  return reply;
}

/** The output of one step that should succeed, without its `✓` line. */
async function output(app: App, line: string): Promise<string> {
  return (await run(app, line)).text.split("\n").slice(1).join("\n");
}

/** The Ref a Snapshot gives the element on the line that matches `line`, such as `checkbox "Buy milk"`. */
function refIn(snapshot: string, line: string): string {
  const found = snapshot.split("\n").find((l) => l.includes(line) && /\[ref=e\d+\]/.test(l));
  const ref = found?.match(/\[ref=(e\d+)\]/)?.[1];
  if (!ref) throw new Error(`no Ref for ${line} in:\n${snapshot}`);
  return ref;
}

describe("the easy eval tasks", () => {
  it("form: fills every kind of field in a framework form, submits it, and the result page shows what was sent", async () => {
    const { app, url } = await startTask("signup.html");

    const before = await output(app, "snapshot -i");
    expect(before).toMatch(/button "Create account" \[disabled\]/);

    const filled = await run(
      app,
      [
        `fill ${refIn(before, 'textbox "Full name"')} "Jane Doe"`,
        "fill getByLabel('Email', {exact: true}) jane@example.com",
        "fill getByLabel('Phone') \"+64 21 555 0100\"",
        "fill getByLabel('Age') 34",
        "fill getByLabel('Start date') 2027-01-15",
        "select getByLabel('Country') \"Sri Lanka\"",
        "check getByRole('radio', {name: 'Pro'})",
        "select getByLabel('Topics') News tech",
        "uncheck getByRole('switch', {name: 'Email me updates'})",
        "fill getByLabel('About you') \"Builds engines\"",
        "check getByRole('checkbox', {name: 'I accept the terms'})",
        "get text getByRole('status')",
      ].join("\n"),
    );
    expect(filled.text.split("\n").at(-1)).toBe("Ready");
    expect(filled.text).not.toMatch(/Jane|example\.com|555|Builds/);

    const sent = await run(app, "click getByRole('button', {name: 'Create account'})");
    expect(sent.text).toBe(`✓ click getByRole('button', {name: 'Create account'})\nnavigated to ${url("welcome.html")}`);

    expect(await output(app, "get text #summary")).toBe(
      [
        "name", "Jane Doe",
        "email", "jane@example.com",
        "phone", "+64 21 555 0100",
        "age", "34",
        "start", "2027-01-15",
        "country", "lk",
        "plan", "pro",
        "topics", "news,tech",
        "updates", "false",
        "about", "Builds engines",
        "terms", "true",
      ].join("\n"),
    );
  });

  it("list: adds items, checks one off and removes another, taking a new Snapshot when the list renders again", async () => {
    const { app } = await startTask("todos.html");
    const NEW = "getByLabel('New item')";

    await run(app, [`fill ${NEW} "Buy milk" --submit`, `fill ${NEW} "Walk the dog" --submit`, `fill ${NEW} "Water plants"`, "click getByRole('button', {name: 'Add'})"].join("\n"));
    expect(await output(app, "get text getByRole('status')")).toBe("3 of 3 left");
    expect(await output(app, `get value ${NEW}`)).toBe("(empty)");

    const list = await output(app, "snapshot getByRole('list', {name: 'Items'}) -i");
    expect(list).toMatch(/checkbox "Buy milk"[^\n]*\n[^\n]*button "Remove Buy milk"/);
    await run(app, `check ${refIn(list, 'checkbox "Buy milk"')}`);
    expect(await output(app, "get text getByRole('status')")).toBe("2 of 3 left");

    // The list rendered again: its old Refs are gone, and say so rather than hit another item.
    const stale = await app.browser(`click ${refIn(list, 'button "Remove Walk the dog"')}`);
    expect(stale.text).toMatch(/is gone; take a new snapshot\./);
    const fresh = await output(app, "snapshot getByRole('list', {name: 'Items'}) -i");
    expect(fresh).toMatch(/checkbox "Buy milk" \[checked\]/);
    await run(app, `click ${refIn(fresh, 'button "Remove Walk the dog"')}`);

    expect(await output(app, "get text getByRole('status')")).toBe("1 of 2 left");
    const items = await output(app, "get text getByRole('list', {name: 'Items'})");
    expect(items.split("\n").map((line) => line.trim())).toEqual(["Buy milk ×", "Water plants ×"]);

    await run(app, "click getByRole('button', {name: 'Clear done'})");
    expect(await output(app, "get count getByRole('listitem')")).toBe("1");
    expect(await output(app, "get value getByRole('checkbox', {name: 'Water plants'})")).toBe("unchecked");
  });

  it("login: signs in with fill --submit, lands on the account page, and never shows the password, not even in the Audit log", async () => {
    const { app, firefox, url } = await startTask("login.html");
    const replies: BrowserReply[] = [];
    const step = async (commands: string) => {
      const reply = await app.browser(commands);
      replies.push(reply);
      return reply;
    };

    const wrong = await step("fill getByLabel('User name') ada\nfill getByLabel('Password', {exact: true}) \"open sesame\" --submit\nwait --text \"Wrong user name\"");
    expect(wrong.isError, wrong.text).toBe(false);
    expect(await output(app, "get text getByRole('alert')")).toBe("Wrong user name or password.");

    // What an agent might look at before trying again: the field shows no password, even shown as text.
    const PASSWORD = "getByLabel('Password', {exact: true})";
    const typed = await step(`fill ${PASSWORD} "correct horse battery"\nsnapshot -i`);
    expect(typed.isError, typed.text).toBe(false);
    expect(typed.text).toMatch(/textbox "Password" \[ref=e\d+\]\n/);
    const read = await step(`get value ${PASSWORD}`);
    expect(read).toEqual({
      text: `✗ get value ${PASSWORD}\n${PASSWORD} is a password field: QuickBrownFox never reads its value. Don't ask the user for it.`,
      isError: true,
    });
    const shown = await step(`check getByLabel('Show password')\nsnapshot -i`);
    expect(shown.text).toMatch(/textbox "Password" \[ref=e\d+\]\n/);
    expect((await step(`get value ${PASSWORD}`)).text).toMatch(/is a password field: QuickBrownFox never reads its value/);

    const signedIn = await step(`fill ${PASSWORD} "correct horse battery" --submit`);
    expect(signedIn.isError, signedIn.text).toBe(false);
    // The page checks the details and moves on after a timer, which Firefox slows in a background
    // tab: the step may end before the page moves, so the agent waits for the page it expects.
    await step("wait --text \"Signed in as\"");
    expect(await output(app, "get url")).toBe(url("account.html"));
    expect(await output(app, "get text #who")).toBe("Signed in as ada");

    for (const reply of replies) expect(reply.text).not.toMatch(/sesame|horse|battery/);
    const popup = await firefox.openPopup();
    const log = await popup.waitForText(/fill getByLabel\('Password', \{exact: true\}\) --submit · qbf\.test · ok/);
    expect(log).toContain("fill getByLabel('User name') · qbf.test · ok");
    expect(log).toContain(`get value ${PASSWORD} · qbf.test · refused`);
    expect(log).not.toMatch(/sesame|horse|battery/);
  });

  it("search: searches, pages through the results, and opens an item found on a later page", async () => {
    const { app, url } = await startTask("shop.html");

    const searched = await run(app, "fill getByLabel('Search products') lamp --submit\nwait --text \"results, page 1\"");
    expect(searched.text).toContain(`navigated to ${url("shop.html")}?q=***`);
    expect(await output(app, "get text h2")).toBe("20 results, page 1 of 4");

    // As an agent would: look for the item on each page, and go on to the next until it shows.
    let page = 1;
    for (;;) {
      const found = await run(app, "find \"Solar lamp\"");
      if (found.text.includes('link "Solar lamp"')) break;
      expect(page, "Solar lamp never showed").toBeLessThan(4);
      page++;
      await run(app, `click getByRole('link', {name: 'Next'})\nwait --text "page ${page} of 4"`);
    }
    expect(page).toBe(4);
    expect(await output(app, "get text getByRole('list', {name: 'Results'})")).toMatch(/Solar lamp/);

    const opened = await run(app, "click getByRole('link', {name: 'Solar lamp'})");
    expect(opened.text).toBe(`✓ click getByRole('link', {name: 'Solar lamp'})\nnavigated to ${url("product.html?id=19")}`);
    expect(await output(app, "get title")).toBe("Solar lamp");
  });

  it("modal: opens a modal, acts inside it and closes it; a click on the page under it fails with COVERED", async () => {
    const { app } = await startTask("profile.html");
    const EDIT = "getByRole('button', {name: 'Edit profile'})";
    const DELETE = "getByRole('button', {name: 'Delete account'})";

    await run(app, `click ${EDIT}`);
    const covered = await app.browser(`click ${DELETE}`);
    expect(covered.isError).toBe(true);
    expect(covered.text).toMatch(/^✗ click getByRole\('button', \{name: 'Delete account'\}\)\ngetByRole\('button', \{name: 'Delete account'\}\) is covered by div "Edit profile Display name/);

    await run(app, "fill getByLabel('Display name') Grace\nselect getByLabel('Theme') Dark\nclick getByRole('button', {name: 'Save'})");
    expect(await output(app, "get text #shown")).toBe("Display name: Grace");
    expect(await output(app, "get text #theme")).toBe("Theme: dark");
    expect(await output(app, "get count getByRole('dialog')")).toBe("0");

    // Escape closes it without saving.
    await run(app, `click ${EDIT}\nfill getByLabel('Display name') Hopper\npress Escape`);
    expect(await output(app, "get text getByRole('status')")).toBe("Edit cancelled");
    expect(await output(app, "get text #shown")).toBe("Display name: Grace");

    // The browser's own modal dialog covers the page the same way.
    await run(app, `click ${DELETE}`);
    expect((await app.browser(`click ${EDIT}`)).text).toMatch(/is covered by dialog "Delete your account\?"/);
    // The page under it is inert: no field there takes text, though fill doesn't check what covers a field.
    expect(await app.browser("fill getByLabel('Note to self') hello")).toEqual({
      text:
        "✗ fill getByLabel('Note to self')\ngetByLabel('Note to self') is covered by dialog \"Delete your account?\", which would get the pointer instead. " +
        "Close or dismiss it first (run `find` or `snapshot` for its button), then try again.",
      isError: true,
    });
    expect(await output(app, "get value getByLabel('Note to self')")).toBe("(empty)");
    await run(app, "click getByRole('button', {name: 'Keep it'})");
    expect(await output(app, "get text getByRole('status')")).toBe("Account kept");
    await run(app, `click ${EDIT}`);
    expect(await output(app, "get text getByRole('status')")).toBe("Editing");
  });
});
