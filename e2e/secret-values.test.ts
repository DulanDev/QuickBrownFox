/**
 * Secret fields' values (passwords, card numbers, security codes, one-time
 * codes) never reach an App, also where a name or a text is made of the
 * fields in an element (ticket 88).
 */
import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App on the fixture page, with Read consent for its Site. Every secret value there holds SECRET. */
async function onPage(): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/secret-names.html")}`);
  await app.browser("snapshot");
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  return { app, firefox, harness };
}

const SECRET = "9022";

/** The answer to a command that must work, without the line that repeats it. */
async function answer(app: App, command: string): Promise<string> {
  const reply = await app.browser(command);
  expect(reply.isError, reply.text).toBe(false);
  return reply.text.split("\n").slice(1).join("\n");
}

/** The lines of a target's Snapshot without their Refs. */
async function outline(app: App, target: string): Promise<string[]> {
  return (await answer(app, `snapshot ${target}`)).replace(/ \[ref=\w+\]/g, "").split("\n");
}

/** The names of the elements with that role in a target's Snapshot, in page order, without those that have none. */
async function names(app: App, target: string, role: string): Promise<string[]> {
  const lines = await outline(app, target);
  return lines.flatMap((line) => new RegExp(`^ *- ${role} "([^"]*)"`).exec(line)?.[1] ?? []);
}

describe("a secret field's value", () => {
  it("is left out of the names of what is around it, which keep the rest", async () => {
    const { app } = await onPage();

    // The cell's name only repeats its text now, so the Snapshot shows the text alone, as around an empty field.
    expect(await outline(app, "#cell")).toEqual(["- table:", "  - row:", "    - cell:", "      - text: Card number", "      - textbox"]);
    expect(await answer(app, "get count getByRole('cell', { name: 'Card number', exact: true })")).toBe("1");
  });

  it("is left out for every kind of secret field", async () => {
    const { app } = await onPage();

    expect(await names(app, "#kinds", "button")).toEqual([
      "Password",
      "Shown password",
      "New password",
      "Card",
      "Security code",
      "One-time code",
      "Long code sent",
      "Drawn code",
      "Plain code sent",
    ]);
  });

  it("is left out of names that point to the field, or hold it in a label, a nested reference or a shadow root", async () => {
    const { app } = await onPage();

    expect(await names(app, "#pointed", "link")).toEqual(["Pay with Your card", "One Two", "Pay with", "Owner"]);
    expect(await names(app, "#pointed", "textbox")).toEqual(["Your card", "Nickname"]);
    expect(await outline(app, "#form")).toEqual(['- form "Pay with Your card":', '  - button "Send"']);
    expect(await names(app, "#open-root", "button")).toEqual(["Open"]);
    expect(await names(app, "#closed-root", "link")).toEqual(["Closed"]);
  });

  it("is left out of what a textbox of the page's own holds, where that is in a name", async () => {
    const { app } = await onPage();

    expect(await names(app, "#custom", "button")).toEqual(["Custom code here"]);
  });

  it("is in no name or text of any command, and no Locator matches on it", async () => {
    const { app } = await onPage();

    for (const command of ["snapshot", "snapshot -i", "get text", "get markdown", "get links"]) {
      expect(await answer(app, command), command).not.toContain(SECRET);
    }
    const links = (await answer(app, "get links")).replace(/http:\/\/[^/]+/g, "").split("\n");
    expect(links).toEqual([
      "Pay with Your card — /labelledby",
      "One Two — /nested",
      "Pay with — /hidden",
      "Owner — /owns",
      expect.stringMatching(/\/only$/),
      "Closed — /closed",
      "To — /to",
    ]);
    expect((await app.browser(`find ${SECRET}`)).text).toMatch(/nothing|no match/i);
    for (const role of ["cell", "button", "link", "form", "textbox"]) {
      expect(await answer(app, `get count getByRole('${role}', { name: '${SECRET}' })`), role).toBe("0");
    }
    expect(await answer(app, `get count getByLabel('${SECRET}')`)).toBe("0");
    expect(await answer(app, `get count getByText('${SECRET}')`)).toBe("0");
    // The list of matches in an error names them too.
    const several = await app.browser("get value button");
    expect(several.text).toContain('- button "Card"');
    expect(several.text).not.toContain(SECRET);
  });

  it("is left out of the text of an image, and of an element the page hid after the Snapshot", async () => {
    const { app, harness } = await onPage();

    expect((await answer(app, "get text #drawn")).trim()).toBe("Drawn");

    const shown = await answer(app, "snapshot");
    const group = /- group "Codes" \[ref=(e\d+)\]/.exec(shown)![1]!;
    const editor = /- textbox "Editor" \[ref=(e\d+)\]/.exec(shown)![1]!;
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/secret-names.html#hide")}`);
    expect(await answer(app, `get text ${group}`)).toBe("Codes  here");
    expect(await answer(app, `get value ${editor}`)).toBe("Edit  here");
  });

  it("can't be guessed piece by piece with a CSS selector", async () => {
    const { app } = await onPage();
    const count = (selector: string) => answer(app, `get count ${JSON.stringify(selector)}`);

    for (const guess of ["input[value^='4111']", "td:has([value*='9022'])", "input[VALUE]#card", "#card[v\\61lue^='4']", "[type=password][value^=h]"]) {
      expect(await count(guess), guess).toBe("0");
    }
    // A test hidden from us in what Firefox reads otherwise: the selector is refused, or matches nothing.
    for (const trick of [
      ":-moz-any(url(/*), #card[value^='4'], [x='*/'])",
      ":is(\\75rl(/*), #card[value^='4'], [x='*/'])",
      ":is([x=url(a\")], #card[value^='4'], [x=\"y\"])",
      "/*'*/#card[value^='4111 9,b'], #card[value^='4111 9']/*'*/",
      "/*'*/#card[value^='4,b']/*'*/",
    ]) {
      const reply = await app.browser(`get count ${JSON.stringify(trick)}`);
      expect(reply.text.split("\n")[1], trick).toMatch(/^0$|CSS selector/);
    }
    // As if the field had no value, whatever it holds.
    expect(await count("#card:not([value^='4111'])")).toBe("1");
    expect(await count("#card:not([value^='5'])")).toBe("1");
    expect(await count("#ordinary input[value='250'], #ordinary button:has([value='3'])")).toBe("2");
  });

  it("is left out of what an action says covers its target", async () => {
    const { app, firefox } = await onPage();
    await app.browser("click #under");
    const popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to interact with qbf\.test/);
    await popup.click("Allow Interact this session for qbf.test");
    await popup.waitForText(/Sites agents may act on\n+qbf\.test/i);

    const reply = await app.browser("click #under");

    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('#under is covered by button "Cover", ');
  });

  it("is the only thing left out: an ordinary field's value stays in the names made of it", async () => {
    const { app } = await onPage();

    expect(await names(app, "#ordinary", "button")).toEqual(["Amount 250 pounds", "Pay 3 times", "Note for rent"]);
    expect(await names(app, "#ordinary", "link")).toEqual(["To"]);
  });
});
