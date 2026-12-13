import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App on the shadow DOM fixture, with Read consent for qbf.test only. */
async function onComponents(): Promise<{ app: App; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/shadow/page.html")}`);
  await app.browser("get text");
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  return { app, harness };
}

/**
 * The fixture's Snapshot: an open shadow root with slotted content, a closed
 * one with a closed one nested in it, and frames inside a shadow root.
 */
const COMPONENTS = [
  '- heading "Components" [level=1]',
  '- heading "Open card" [level=2]',
  "- paragraph: Slotted note",
  '- textbox "Email" [ref=e1]: "ada@example.com"',
  '- button "Open action" [ref=e2]',
  "- paragraph: No footer",
  '- button "Closed action" [ref=e3]',
  '- textbox "Nested field" [ref=e4]: "deep"',
  '- button "Nested action" [ref=e5]',
  '- iframe "Inside shadow":',
  '  - textbox "Coupon" [ref=f1e1]: "SAVE10"',
  "  - paragraph: Applied at the end.",
  '- iframe "Shadow ad" [no consent for other.test]',
].join("\n");

describe("shadow DOM", () => {
  it("shows open, closed and nested shadow roots where the page renders them, with Refs that last and resolve", async () => {
    const { app, harness } = await onComponents();

    const first = await app.browser("snapshot");
    // Slotted content appears once, in its slot; content no slot takes never appears.
    expect(first).toEqual({ isError: false, text: `✓ snapshot\n${COMPONENTS}` });
    expect(first.text.match(/Slotted note/g)).toHaveLength(1);
    expect(first.text).not.toContain("Never shown");

    // The same elements keep their Refs in the next Snapshot.
    expect(await app.browser("snapshot")).toEqual(first);
    expect((await app.browser("snapshot -i")).text).toBe(
      [
        "✓ snapshot --interactive",
        '- textbox "Email" [ref=e1]: "ada@example.com"',
        '- button "Open action" [ref=e2]',
        '- button "Closed action" [ref=e3]',
        '- textbox "Nested field" [ref=e4]: "deep"',
        '- button "Nested action" [ref=e5]',
        '- iframe "Inside shadow":',
        '  - textbox "Coupon" [ref=f1e1]: "SAVE10"',
        '- iframe "Shadow ad" [no consent for other.test]',
      ].join("\n"),
    );

    expect(await app.browser("get value e1\nget text e3\nget value e4\nget text e5\nget value f1e1")).toEqual({
      isError: false,
      text: ["✓ get value e1", "ada@example.com", "✓ get text e3", "Closed action", "✓ get value e4", "deep", "✓ get text e5", "Nested action", "✓ get value f1e1", "SAVE10"].join(
        "\n",
      ),
    });

    // A scoped Snapshot starts from an element inside a closed root.
    expect(await app.browser("snapshot e4")).toEqual({ isError: false, text: '✓ snapshot e4\n- textbox "Nested field" [ref=e4]: "deep"' });

    // Text, of the page or of a host, is what the page renders: shadow content and slotted content, once.
    const page = await app.browser("get text");
    for (const shown of ["Open card", "Slotted note", "No footer", "Closed action", "Nested action"]) expect(page.text).toContain(shown);
    expect(page.text).not.toContain("Never shown");
    expect(page.text.match(/Slotted note/g)).toHaveLength(1);
    const card = await app.browser("get text open-card");
    expect(card.text).toMatch(/^✓ get text open-card\nOpen card\s+Slotted note\s+Email\s+Open action\s+No footer$/);

    // Removing the closed card's host ends the Refs inside it, nested ones included.
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/shadow/page.html#remove")}`);
    expect(await app.browser("get text e3")).toEqual({ isError: true, text: "✗ get text e3\ne3 is gone; take a new snapshot." });
    expect(await app.browser("get value e4")).toEqual({ isError: true, text: "✗ get value e4\ne4 is gone; take a new snapshot." });
    // The open card is still there.
    expect((await app.browser("get text e2")).text).toBe("✓ get text e2\nOpen action");
  });

  it("finds elements inside shadow roots with locators and find", async () => {
    const { app } = await onComponents();

    const found = await app.browser("find action");
    expect(found).toEqual({
      isError: false,
      text: ["✓ find action", '- button "Open action" [ref=e1]', '- button "Closed action" [ref=e2]', '- button "Nested action" [ref=e3]'].join("\n"),
    });

    const reply = await app.browser(
      [
        "get count '.action'",
        "get text getByRole('button', {name: 'Nested action'})",
        "get value getByLabel('Nested field')",
        "get text getByText('Slotted note')",
        "get count getByText('Never shown')",
        "get count p",
        "get text 'inner-widget button'",
      ].join("\n"),
    );
    expect(reply).toEqual({
      isError: false,
      text: [
        "✓ get count .action",
        "2",
        "✓ get text getByRole('button', {name: 'Nested action'})",
        "Nested action",
        "✓ get value getByLabel('Nested field')",
        "deep",
        "✓ get text getByText('Slotted note')",
        "Slotted note",
        "✓ get count getByText('Never shown')",
        "0",
        // Two paragraphs on the page (one slotted, one a slot's fallback) and one in the frame inside a shadow root.
        "✓ get count p",
        "3",
        // A CSS selector reaches across shadow boundaries: the button is inside inner-widget's root.
        '✓ get text "inner-widget button"',
        "Nested action",
      ].join("\n"),
    });
    // Refs a locator hands out in a several-matches failure work too.
    const several = await app.browser("get text '.action'");
    expect(several.isError).toBe(true);
    expect(several.text).toContain('- button "Open action" [ref=e1]');
    expect(several.text).toContain('- button "Closed action" [ref=e2]');
  });
});
