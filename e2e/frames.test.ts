import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App on a fixture page on qbf.test, with Read consent for qbf.test only. */
async function onPage(path: string): Promise<{ app: App; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", path)}`);
  await app.browser("snapshot");
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  return { app, harness };
}

/** The checkout fixture's Snapshot: a same-Site frame with one nested in it, and a frame from other.test. */
const CHECKOUT = [
  '- heading "Checkout" [level=1]',
  '- button "Top button" [ref=e1]',
  '- iframe "Payment":',
  '  - textbox "Name on card" [ref=f1e1]: "Ada Lovelace"',
  '  - button "Pay" [ref=f1e2]',
  '  - iframe "Inner":',
  '    - textbox "Coupon" [ref=f2e1]: "SAVE10"',
  "    - paragraph: Applied at the end.",
  '- iframe "Ad"',
].join("\n");

describe("same-Site iframes", () => {
  it("nest each frame's Snapshot under its iframe line, with frame-prefixed Refs", async () => {
    const { app } = await onPage("/frames/checkout.html");

    const reply = await app.browser("snapshot");

    expect(reply).toEqual({ isError: false, text: `✓ snapshot\n${CHECKOUT}` });
  });

  it("never show a frame from another Site without that Site's consent", async () => {
    const { app } = await onPage("/frames/checkout.html");

    const { text } = await app.browser("snapshot");

    expect(text).toMatch(/^- iframe "Ad"$/m);
    expect(text).not.toContain("Secret ad text");
    expect(text).not.toContain("Buy now");
  });

  it("resolve frame Refs, nested ones included, in get text and get value", async () => {
    const { app } = await onPage("/frames/checkout.html");
    await app.browser("snapshot");

    const reply = await app.browser("get value f1e1\nget text f1e2\nget value f2e1\nget text e1");

    expect(reply).toEqual({
      isError: false,
      text: ["✓ get value f1e1", "Ada Lovelace", "✓ get text f1e2", "Pay", "✓ get value f2e1", "SAVE10", "✓ get text e1", "Top button"].join(
        "\n",
      ),
    });
  });

  it("say a frame Ref is unknown when no Snapshot showed that frame", async () => {
    const { app } = await onPage("/frames/checkout.html");
    await app.browser("snapshot");

    const reply = await app.browser("get text f9e1");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^✗ get text f9e1\nf9e1 is not a Ref on this page\./);
  });

  it("apply -i and --depth through frames", async () => {
    const { app } = await onPage("/frames/checkout.html");

    expect((await app.browser("snapshot -i")).text).toBe(
      [
        "✓ snapshot --interactive",
        '- button "Top button" [ref=e1]',
        '- iframe "Payment":',
        '  - textbox "Name on card" [ref=f1e1]: "Ada Lovelace"',
        '  - button "Pay" [ref=f1e2]',
        '  - iframe "Inner":',
        '    - textbox "Coupon" [ref=f2e1]: "SAVE10"',
        '- iframe "Ad"',
      ].join("\n"),
    );
    expect((await app.browser("snapshot --depth 2")).text).toBe(
      [
        "✓ snapshot --depth 2",
        '- heading "Checkout" [level=1]',
        '- button "Top button" [ref=e1]',
        '- iframe "Payment":',
        '  - textbox "Name on card" [ref=f1e1]: "Ada Lovelace"',
        '  - button "Pay" [ref=f1e2]',
        '  - iframe "Inner"',
        '- iframe "Ad"',
      ].join("\n"),
    );
    expect((await app.browser("snapshot --depth 1")).text).toBe(
      ["✓ snapshot --depth 1", '- heading "Checkout" [level=1]', '- button "Top button" [ref=e1]', '- iframe "Payment"', '- iframe "Ad"'].join(
        "\n",
      ),
    );
  });

  it("end only a frame's own Refs when it reloads", async () => {
    const { app, harness } = await onPage("/frames/checkout.html");
    await app.browser("snapshot");
    expect((await app.browser("get value f1e1")).isError).toBe(false);

    harness.signal("reload-payment");
    // The frame polls for the signal, then reloads.
    let stale = await app.browser("get value f1e1");
    for (let tries = 0; !stale.isError && tries < 50; tries++) {
      await new Promise((r) => setTimeout(r, 100));
      stale = await app.browser("get value f1e1");
    }

    expect(stale).toEqual({ isError: true, text: expect.stringMatching(/^✗ get value f1e1\nf1e1 is gone; take a new snapshot\./) });
    // The nested frame went with it; the top page's Refs keep working.
    expect((await app.browser("get value f2e1")).text).toMatch(/f2e1 is gone; take a new snapshot/);
    expect(await app.browser("get text e1")).toEqual({ isError: false, text: "✓ get text e1\nTop button" });

    // A new Snapshot gives the reloaded frame new Refs, which work. Its nested frame is a new frame, with a new number.
    expect((await app.browser("snapshot")).text).toBe(`✓ snapshot\n${CHECKOUT.replace("f2e1", "f3e1")}`);
    expect(await app.browser("get value f1e1")).toEqual({ isError: false, text: "✓ get value f1e1\nAda Lovelace" });
  });

  it("show a frame not loaded yet, or with nothing to show, as its line alone", async () => {
    const { app } = await onPage("/frames/late.html");

    const reply = await app.browser("snapshot");

    expect(reply).toEqual({
      isError: false,
      text: ["✓ snapshot", '- button "Ready" [ref=e1]', '- iframe "Empty"', '- iframe "Late"'].join("\n"),
    });
  });

  it("match locators and get count inside frames, nested ones included", async () => {
    const { app } = await onPage("/frames/checkout.html");

    const reply = await app.browser(
      [
        "get value getByLabel('Name on card')",
        "get value getByLabel('Coupon')",
        "get text getByText('Applied at the end')",
        "get count getByRole('textbox')",
        "get count getByRole('button')",
        "get count 'input'",
      ].join("\n"),
    );

    expect(reply).toEqual({
      isError: false,
      text: [
        "✓ get value getByLabel('Name on card')",
        "Ada Lovelace",
        "✓ get value getByLabel('Coupon')",
        "SAVE10",
        "✓ get text getByText('Applied at the end')",
        "Applied at the end.",
        "✓ get count getByRole('textbox')",
        "2",
        // Top button and Pay: the Ad frame's "Buy now" is on another Site, and never read.
        "✓ get count getByRole('button')",
        "2",
        "✓ get count input",
        "2",
      ].join("\n"),
    });
  });

  it("list matches from several frames with frame Refs, which then resolve", async () => {
    const { app } = await onPage("/frames/checkout.html");

    const several = await app.browser("get text getByRole('textbox')");

    expect(several.isError).toBe(true);
    expect(several.text).toContain("getByRole('textbox') matches 2 elements");
    expect(several.text).toContain('- textbox "Name on card" [ref=f1e1]: "Ada Lovelace"');
    expect(several.text).toContain('- textbox "Coupon" [ref=f2e1]: "SAVE10"');
    expect(await app.browser("get value f2e1")).toEqual({ isError: false, text: "✓ get value f2e1\nSAVE10" });
  });

  it("find matches in same-Site frames, with frame Refs that then resolve, and never in a frame from another Site", async () => {
    const { app } = await onPage("/frames/checkout.html");

    const coupon = await app.browser("find coupon\nget value f2e1");
    expect(coupon).toEqual({
      isError: false,
      text: ['✓ find coupon', '- textbox "Coupon" [ref=f2e1]: "SAVE10"', "✓ get value f2e1", "SAVE10"].join("\n"),
    });

    // The iframe's own line matches by its name too; the frame's elements carry the frame's Refs.
    const pay = await app.browser("find pay\nget text f1e1");
    expect(pay).toEqual({
      isError: false,
      text: ["✓ find pay", '- iframe "Payment"', '- button "Pay" [ref=f1e1]', "✓ get text f1e1", "Pay"].join("\n"),
    });
    expect((await app.browser("find buy now")).text).toBe("✓ find buy now\nnothing found");
  });
});
