import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/**
 * A paired App on the find fixture, with or without Read consent for qbf.test.
 * Consent is asked for with `get text`, so no Ref is given out before `find`.
 */
async function onPage(path = "/find/page.html", { consent = true } = {}): Promise<{ app: App; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", path)}`);
  if (consent) {
    await app.browser("get text");
    const popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to read qbf\.test/);
    await popup.click("Allow Read for qbf.test");
    await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  }
  return { app, harness };
}

const FOUND = [
  '- link "Sign in" [ref=e1]',
  '- heading "Sign in to your account" [level=2] [ref=e2]',
  "- paragraph [ref=e3]: Already registered? Please sign in below.",
  '- button "Sign In" [ref=e4]',
  "- generic [ref=e5]: Trouble? You can SIGN IN with a code.",
];

describe("find", () => {
  it("returns each visible match's innermost element as an outline line with its Ref, ignoring case", async () => {
    const { app } = await onPage();

    const reply = await app.browser('find "sign in"');

    // Not the navigation, region, form or main around the matches, and nothing hidden.
    expect(reply).toEqual({ isError: false, text: ['✓ find "sign in"', ...FOUND].join("\n") });
  });

  it("gives the same Refs a Snapshot gives, and they work in get text", async () => {
    const { app } = await onPage();
    await app.browser('find "sign in"');

    const snapshot = await app.browser("snapshot -i");
    expect(snapshot.text).toContain('- link "Sign in" [ref=e1]');
    expect(snapshot.text).toContain('- button "Sign In" [ref=e4]');

    expect((await app.browser("get text e3")).text).toBe("✓ get text e3\nAlready registered? Please sign in below.");
    expect((await app.browser("get text e5")).text).toBe("✓ get text e5\nTrouble? You can SIGN IN with a code.");
    // A second find hands out the same Refs again.
    expect((await app.browser("find trouble")).text).toBe(`✓ find trouble\n${FOUND[4]}`);
  });

  it("says nothing was found, and the call goes on", async () => {
    const { app } = await onPage();

    const reply = await app.browser('find "zebra crossing"\nget title');

    expect(reply).toEqual({ isError: false, text: '✓ find "zebra crossing"\nnothing found\n✓ get title\nFind me' });
  });

  it("fails without Read consent", async () => {
    const { app } = await onPage("/find/page.html", { consent: false });

    const reply = await app.browser('find "sign in"');

    expect(reply).toEqual({
      isError: true,
      text:
        '✗ find "sign in"\nno Read consent for qbf.test. Ask the user to allow it: they click the QuickBrownFox button ' +
        "in the Firefox toolbar and choose Allow Read for qbf.test. Then try again.",
    });
  });

  it("caps the matches it shows and says how many were left out", async () => {
    const { app } = await onPage("/find/many.html");

    const reply = await app.browser("find item");

    const lines = reply.text.split("\n");
    expect(lines[0]).toBe("✓ find item");
    expect(lines[1]).toBe('- button "Item 1" [ref=e1]');
    expect(lines.filter((l) => l.startsWith("- button"))).toHaveLength(100);
    expect(lines.at(-1)).toBe("[150 matches: 50 more not shown. Find a longer text to see fewer]");
  });
});
