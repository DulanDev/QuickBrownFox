import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/**
 * A paired App on the form fixture, with or without Read consent for qbf.test.
 * With consent it has taken a Snapshot, so the form's Refs are those in
 * `e2e/snapshot.test.ts`: e3 Name, e5 Password, e6 Free, e7 Pro, e8 Colour,
 * e11 Send me news, e12 About you, e13 Create account.
 */
async function onForm({ consent = true } = {}): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/form.html")}`);
  if (consent) {
    await app.browser("snapshot");
    const popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to read qbf\.test/);
    await popup.click("Allow Read for qbf.test");
    await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
    expect((await app.browser("snapshot")).isError).toBe(false);
  }
  return { app, firefox, harness };
}

describe("Ref targets", () => {
  it("get text reads one element's visible text, and the whole page's with no target", async () => {
    const { app } = await onForm();

    expect(await app.browser("get text e13")).toEqual({ isError: false, text: "✓ get text e13\nCreate account" });
    expect(await app.browser("get text e2")).toEqual({ isError: false, text: "✓ get text e2\nOther page" });
    const page = await app.browser("get text");
    expect(page.text).toMatch(/^✓ get text\n/);
    expect(page.text).toContain("Tell us about yourself.");
  });

  it("get value reads a textbox, a textarea, a select, a checkbox and a radio", async () => {
    const { app } = await onForm();

    const reply = await app.browser("get value e3\nget value e4\nget value e12\nget value e8\nget value e11\nget value e6\nget value e7");

    expect(reply).toEqual({
      isError: false,
      text: [
        "✓ get value e3",
        "Ada Lovelace",
        "✓ get value e4",
        "(empty)",
        "✓ get value e12",
        "Likes engines",
        "✓ get value e8",
        "Blue",
        "✓ get value e11",
        "checked",
        "✓ get value e6",
        "unchecked",
        "✓ get value e7",
        "checked",
      ].join("\n"),
    });
  });

  it("get value fails on an element that holds no value, and never reads a password", async () => {
    const { app } = await onForm();

    const button = await app.browser("get value e13");
    expect(button.isError).toBe(true);
    expect(button.text).toMatch(/^✗ get value e13\ne13 holds no value/);

    const password = await app.browser("get value e5");
    expect(password.isError).toBe(true);
    expect(password.text).toMatch(/^✗ get value e5\ne5 is a password field/);
    expect(password.text).not.toContain("hunter2");
  });

  it("never reads a card number, security code, one-time code or shown password, in get value or the Snapshot", async () => {
    const { app, harness } = await onForm();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/secrets.html")}`);

    const snapshot = await app.browser("snapshot -i");
    expect(snapshot.text).toBe(
      [
        "✓ snapshot --interactive",
        '- form "Checkout":',
        '  - textbox "Nickname" [ref=e1]: "Ada"',
        '  - textbox "Card number" [ref=e2]',
        '  - textbox "Security code" [ref=e3]',
        '  - textbox "Code we sent you" [ref=e4]',
        '  - textbox "Shown password" [ref=e5]',
      ].join("\n"),
    );
    expect((await app.browser("get value e1")).text).toBe("✓ get value e1\nAda");
    const refused = [
      ["e2", "a card number field"],
      ["e3", "a card security code field"],
      ["e4", "a one-time code field"],
      ["e5", "a password field"],
    ];
    for (const [ref, what] of refused) {
      const reply = await app.browser(`get value ${ref}`);
      expect(reply).toEqual({
        isError: true,
        text: `✗ get value ${ref}\n${ref} is ${what}: QuickBrownFox never reads its value. Don't ask the user for it.`,
      });
    }
    const page = await app.browser("get text");
    for (const secret of ["4242424242424242", "737", "902211", "hunter2-shown"]) expect(page.text).not.toContain(secret);
  });

  it("a Ref whose element was removed is gone", async () => {
    const { app, harness } = await onForm();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/form.html#remove")}`);

    const reply = await app.browser("get value e12");

    expect(reply).toEqual({ isError: true, text: "✗ get value e12\ne12 is gone; take a new snapshot." });
    // The element next to it still answers: the document is the same.
    expect((await app.browser("get text e13")).text).toBe("✓ get text e13\nCreate account");
  });

  it("a Ref from before a navigation is gone on the new document", async () => {
    const { app, harness } = await onForm();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/other.html")}`);

    expect(await app.browser("get text e2")).toEqual({ isError: true, text: "✗ get text e2\ne2 is gone; take a new snapshot." });
  });

  it("a Ref from before a navigation is gone even when the new document gave out the same name", async () => {
    const { app, harness } = await onForm();
    const other = await harness.connectApp("Other App");
    const tabId = /tab (\d+)[^\n]*Sign up/.exec((await other.browser("tab list")).text)![1];
    // Refs belong to the Session that took the Snapshot: another Session has none on this tab yet.
    const notYet = await other.browser(`tab select ${tabId}\nget text e2`);
    expect(notYet.isError).toBe(true);
    expect(notYet.text).toMatch(/\ne2 is not a Ref on this page\. Run `snapshot`/);
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/other.html")}`);
    // The other App snapshots the new page in the same tab: it gives out e1 and e2.
    const theirs = await other.browser("snapshot -i\nget text e2");
    expect(theirs.text).toMatch(/link "Back to the form" \[ref=e2\]\n✓ get text e2\nBack to the form$/);

    expect(await app.browser("get text e2")).toEqual({ isError: true, text: "✗ get text e2\ne2 is gone; take a new snapshot." });
  });

  it("a Ref the document never gave out is unknown, and the agent is told to take a snapshot", async () => {
    const { app } = await onForm();

    const reply = await app.browser("get text e999");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^✗ get text e999\ne999 is not a Ref on this page\. Run `snapshot`/);
  });

  it("fails without Read consent before reading anything", async () => {
    const { app } = await onForm({ consent: false });

    for (const line of ["get text e3", "get value e3"]) {
      const reply = await app.browser(line);
      expect(reply.isError).toBe(true);
      expect(reply.text).toBe(
        `✗ ${line}\nno Read consent for qbf.test. Ask the user to allow it: they click the QuickBrownFox button ` +
          "in the Firefox toolbar and choose Allow Read for qbf.test. Then try again.",
      );
    }
  });

  it("caps a long value", async () => {
    const { app, harness } = await onForm();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/long-field.html")}\nsnapshot -i`);

    const reply = await app.browser("get value e1");

    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/\n\[value cut at 20,000 characters: 5,000 more not shown\. Read on with `get value e1 --offset 20000`\]$/);
    expect(reply.text.length).toBeLessThan(20_200);
  });

  it("is recorded in the audit log with its target", async () => {
    const { app, firefox } = await onForm();
    await app.browser("get value e3");

    const popup = await firefox.openPopup();
    await popup.waitForText(/get value e3/);
  });
});
