import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App on the form fixture, with or without Read consent for qbf.test. */
async function onForm({ consent = true } = {}): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/form.html")}`);
  if (consent) await allowRead(app, firefox);
  return { app, firefox, harness };
}

/** Ask for a Snapshot, and have the user allow Read for qbf.test in the popup. */
async function allowRead(app: App, firefox: Firefox): Promise<void> {
  await app.browser("snapshot");
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
}

const FORM_OUTLINE = [
  "- banner:",
  '  - navigation "Main":',
  "    - list:",
  "      - listitem:",
  '        - link "Home" [ref=e1]',
  "      - listitem:",
  '        - link "Other page" [ref=e2]',
  "- main:",
  '  - heading "Sign up" [level=1]',
  "  - paragraph: Tell us about yourself.",
  '  - form "Sign up":',
  '    - textbox "Name" [ref=e3]: "Ada Lovelace"',
  '    - textbox "Email" [ref=e4]',
  '    - textbox "Password" [ref=e5]',
  '    - group "Plan":',
  '      - radio "Free" [ref=e6]',
  '      - radio "Pro" [checked] [ref=e7]',
  '    - combobox "Colour" [ref=e8]: "Blue"',
  '      - option "Red" [ref=e9]',
  '      - option "Blue" [selected] [ref=e10]',
  '    - checkbox "Send me news" [checked] [ref=e11]',
  '    - textbox "About you" [ref=e12]: "Likes engines"',
  '    - button "Create account" [ref=e13]',
  '    - button "Cancel" [disabled] [ref=e14]',
].join("\n");

describe("snapshot", () => {
  it("outlines a form with roles, names, values and Refs, and never shows a password", async () => {
    const { app } = await onForm();

    const reply = await app.browser("snapshot");

    expect(reply.isError).toBe(false);
    expect(reply.text).toBe(`✓ snapshot\n${FORM_OUTLINE}`);
    expect(reply.text).not.toContain("hunter2");
    expect(reply.text).not.toContain("Hidden button");
  });

  it("with -i keeps only interactive elements and their labelled ancestors", async () => {
    const { app } = await onForm();

    const reply = await app.browser("snapshot -i");

    expect(reply.text).toBe(
      [
        "✓ snapshot --interactive",
        '- navigation "Main":',
        '  - link "Home" [ref=e1]',
        '  - link "Other page" [ref=e2]',
        '- form "Sign up":',
        '  - textbox "Name" [ref=e3]: "Ada Lovelace"',
        '  - textbox "Email" [ref=e4]',
        '  - textbox "Password" [ref=e5]',
        '  - group "Plan":',
        '    - radio "Free" [ref=e6]',
        '    - radio "Pro" [checked] [ref=e7]',
        '  - combobox "Colour" [ref=e8]: "Blue"',
        '    - option "Red" [ref=e9]',
        '    - option "Blue" [selected] [ref=e10]',
        '  - checkbox "Send me news" [checked] [ref=e11]',
        '  - textbox "About you" [ref=e12]: "Likes engines"',
        '  - button "Create account" [ref=e13]',
        '  - button "Cancel" [disabled] [ref=e14]',
      ].join("\n"),
    );
  });

  it("with --depth limits nesting", async () => {
    const { app } = await onForm();

    expect((await app.browser("snapshot --depth 1")).text).toBe("✓ snapshot --depth 1\n- banner\n- main");
    expect((await app.browser("snapshot -i --depth 1")).text).toBe(
      '✓ snapshot --interactive --depth 1\n- navigation "Main"\n- form "Sign up"',
    );
    expect((await app.browser("snapshot --depth 0")).text).toMatch(/--depth takes a whole number of levels, 1 or more/);
  });

  it("keeps each element's Ref across snapshots of one document, and gives new elements new Refs", async () => {
    const { app, harness } = await onForm();
    // -i first: the Refs it hands out stay the same in the full Snapshot.
    await app.browser("snapshot -i");

    // A #fragment keeps the document; the page adds a button when it sees one.
    const reply = await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/form.html#more")}\nsnapshot`);

    expect(reply.text).toContain(FORM_OUTLINE);
    expect(reply.text).toMatch(/\n {2}- button "Added later" \[ref=e15\]$/);
  });

  it("starts Refs again after the tab goes to another page", async () => {
    const { app, harness } = await onForm();
    await app.browser("snapshot");

    const reply = await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/other.html")}\nsnapshot -i`);

    expect(reply.text).toMatch(/✓ snapshot --interactive\n- button "First here" \[ref=e1\]\n- link "Back to the form" \[ref=e2\]$/);
  });

  it("fails without Read consent, naming the Site", async () => {
    const { app } = await onForm({ consent: false });

    const reply = await app.browser("snapshot -i");

    expect(reply.isError).toBe(true);
    expect(reply.text).toBe(
      "✗ snapshot --interactive\nno Read consent for qbf.test. Ask the user to allow it: they click the QuickBrownFox button " +
        "in the Firefox toolbar and choose Allow Read for qbf.test. Then try again.",
    );
  });

  it("is recorded in the audit log", async () => {
    const { app, firefox } = await onForm();
    await app.browser("snapshot -i --depth 2");

    const popup = await firefox.openPopup();
    await popup.waitForText(/snapshot -i --depth 2/);
  });

  it("outlines a real-world page, capped, with -i keeping it small", async () => {
    const { app, harness } = await onForm();
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/wikipedia.html")}`);

    const full = await app.browser("snapshot");
    expect(full.isError).toBe(false);
    expect(full.text).toContain('- heading "The quick brown fox jumps over the lazy dog" [level=1]');
    expect(full.text).toMatch(/\n\[snapshot cut at [\d,]+ characters: [\d,]+ more not shown\. Use -i or --depth to see less\]$/);
    expect(full.text.length).toBeLessThan(21_000);

    const interactive = await app.browser("snapshot -i --depth 3");
    expect(interactive.isError).toBe(false);
    expect(interactive.text).toMatch(/- button "Main menu" \[ref=e\d+\]/);
    expect(interactive.text).toMatch(/- searchbox "Search Wikipedia" \[ref=e\d+\]/);
    expect(interactive.text).toMatch(/- link "Pangram" \[ref=e\d+\]/);
    expect(interactive.text).not.toMatch(/- (paragraph|heading|text)\b/);
  });
});
