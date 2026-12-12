import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App on a fixture page on qbf.test, with Read consent for qbf.test. */
async function onPage(path: string): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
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
  return { app, firefox, harness };
}

describe("snapshot with a scope target", () => {
  it("shows only the target's subtree, starting with its own line", async () => {
    const { app } = await onPage("/snapshot/form.html");
    await app.browser("snapshot");

    const reply = await app.browser("snapshot e8");

    expect(reply).toEqual({
      isError: false,
      text: ["✓ snapshot e8", '- combobox "Colour" [ref=e8]: "Blue"', '  - option "Red" [ref=e9]', '  - option "Blue" [selected] [ref=e10]'].join(
        "\n",
      ),
    });
  });

  it("takes a locator too, and an element of no role of its own shows as generic", async () => {
    const { app } = await onPage("/snapshot/form.html");
    await app.browser("snapshot");

    expect((await app.browser("snapshot getByRole('group')")).text).toBe(
      ["✓ snapshot getByRole('group')", '- group "Plan":', '  - radio "Free" [ref=e6]', '  - radio "Pro" [checked] [ref=e7]'].join("\n"),
    );
    expect((await app.browser("snapshot 'header ul'")).text).toBe(
      [
        '✓ snapshot "header ul"',
        "- list:",
        "  - listitem:",
        '    - link "Home" [ref=e1]',
        "  - listitem:",
        '    - link "Other page" [ref=e2]',
      ].join("\n"),
    );
    expect((await app.browser("snapshot getByText('Tell us')")).text).toBe("✓ snapshot getByText('Tell us')\n- paragraph: Tell us about yourself.");
    expect((await app.browser("snapshot header")).text).toMatch(/^✓ snapshot header\n- banner:\n {2}- navigation "Main":/);
    expect((await app.browser("snapshot 'nav ul > li:first-child'")).text).toBe(
      '✓ snapshot "nav ul > li:first-child"\n- listitem:\n  - link "Home" [ref=e1]',
    );
    expect((await app.browser("snapshot '#more'")).text).toBe("✓ snapshot #more\n- generic");
  });

  it("applies -i and --depth from the target, keeping the target's own line", async () => {
    const { app } = await onPage("/snapshot/form.html");
    await app.browser("snapshot");

    expect((await app.browser("snapshot getByRole('form') --depth 1")).text).toBe(
      "✓ snapshot getByRole('form') --depth 1\n- form \"Sign up\"",
    );
    expect((await app.browser("snapshot getByRole('form') --depth 2")).text).toBe(
      [
        "✓ snapshot getByRole('form') --depth 2",
        '- form "Sign up":',
        '  - textbox "Name" [ref=e3]: "Ada Lovelace"',
        '  - textbox "Email" [ref=e4]',
        '  - textbox "Password" [ref=e5]',
        '  - group "Plan"',
        '  - combobox "Colour" [ref=e8]: "Blue"',
        '  - checkbox "Send me news" [checked] [ref=e11]',
        '  - textbox "About you" [ref=e12]: "Likes engines"',
        '  - button "Create account" [ref=e13]',
        '  - button "Cancel" [disabled] [ref=e14]',
      ].join("\n"),
    );
    // The banner is neither interactive nor named, so -i would drop it from a full Snapshot: as the target, it stays.
    expect((await app.browser("snapshot header -i")).text).toBe(
      ["✓ snapshot header --interactive", "- banner:", '  - navigation "Main":', '    - link "Home" [ref=e1]', '    - link "Other page" [ref=e2]'].join(
        "\n",
      ),
    );
    expect((await app.browser("snapshot header -i --depth 2")).text).toBe(
      ["✓ snapshot header --interactive --depth 2", "- banner:", '  - navigation "Main"'].join("\n"),
    );
  });

  it("gives the same Refs as a full Snapshot of the same document, whichever comes first", async () => {
    const { app } = await onPage("/snapshot/form.html");

    // The scoped Snapshot first: its elements get their Refs now, and keep them.
    const scoped = (await app.browser("snapshot getByRole('form') -i")).text.split("\n").slice(1);
    const full = (await app.browser("snapshot")).text;

    expect(scoped[0]).toBe('- form "Sign up":');
    expect(scoped).toHaveLength(14);
    for (const line of scoped.slice(1)) expect(full).toContain(line.trim());
    // And they work in later steps.
    const name = /textbox "Name" \[ref=(e\d+)\]/.exec(scoped[1]!)![1];
    expect((await app.browser(`get value ${name}`)).text).toBe(`✓ get value ${name}\nAda Lovelace`);
  });

  it("fails as other targets fail: unknown, gone, no match, several matches", async () => {
    const { app, harness } = await onPage("/snapshot/form.html");

    const unknown = await app.browser("snapshot e99");
    expect(unknown).toEqual({ isError: true, text: expect.stringMatching(/^✗ snapshot e99\ne99 is not a Ref on this page\. Run `snapshot`/) });

    await app.browser("snapshot");
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/form.html#remove")}`);
    const gone = await app.browser("snapshot e12");
    expect(gone).toEqual({ isError: true, text: "✗ snapshot e12\ne12 is gone; take a new snapshot." });

    const noMatch = await app.browser("snapshot getByRole('dialog')");
    expect(noMatch).toEqual({
      isError: true,
      text: "✗ snapshot getByRole('dialog')\nnothing matches getByRole('dialog'). Run `snapshot` to see the elements on the page.",
    });

    const several = await app.browser("snapshot getByRole('radio')");
    expect(several).toEqual({
      isError: true,
      text: [
        "✗ snapshot getByRole('radio')",
        "getByRole('radio') matches 2 elements. Name the one you mean by its Ref, or make the target more precise:",
        '- radio "Free" [ref=e6]',
        '- radio "Pro" [checked] [ref=e7]',
      ].join("\n"),
    });

    const malformed = await app.browser("snapshot 'a[['");
    expect(malformed.isError).toBe(true);
    expect(malformed.text).toContain('snapshot: "a[[" is not a valid CSS selector');
  });

  it("says when the target is hidden", async () => {
    const { app, harness } = await onPage("/snapshot/form.html");
    await app.browser("snapshot");

    // The page hides the textarea without removing it.
    const reply = await app.browser(`goto ${harness.siteUrl("qbf.test", "/snapshot/form.html#hide")}\nsnapshot e12`);

    expect(reply.text).toMatch(/✓ snapshot e12\n\(e12 is hidden\)$/);
  });

  it("is documented in help snapshot", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    const { text } = await app.browser("help snapshot");

    expect(text).toContain("snapshot [<target>] [--interactive] [--depth <n>]");
    expect(text).toContain("snapshot <target>");
    expect(text).toContain("help targets");
  });
});

describe("snapshot with a scope target and same-Site iframes", () => {
  it("nests the frames inside the target, with the frames' own Refs", async () => {
    const { app } = await onPage("/frames/checkout.html");
    await app.browser("snapshot");

    const reply = await app.browser("snapshot \"iframe[title='Payment']\"\nget value f2e1");

    expect(reply).toEqual({
      isError: false,
      text: [
        "✓ snapshot \"iframe[title='Payment']\"",
        '- iframe "Payment":',
        '  - textbox "Name on card" [ref=f1e1]: "Ada Lovelace"',
        '  - button "Pay" [ref=f1e2]',
        '  - iframe "Inner":',
        '    - textbox "Coupon" [ref=f2e1]: "SAVE10"',
        "    - paragraph: Applied at the end.",
        "✓ get value f2e1",
        "SAVE10",
      ].join("\n"),
    });
    expect((await app.browser("snapshot \"iframe[title='Payment']\" --depth 2")).text).toBe(
      [
        "✓ snapshot \"iframe[title='Payment']\" --depth 2",
        '- iframe "Payment":',
        '  - textbox "Name on card" [ref=f1e1]: "Ada Lovelace"',
        '  - button "Pay" [ref=f1e2]',
        '  - iframe "Inner"',
      ].join("\n"),
    );
  });

  it("zooms into an element inside a frame, by its frame Ref or a locator, before any full Snapshot", async () => {
    const { app } = await onPage("/frames/checkout.html");

    // No full Snapshot yet: the locator finds the element in its frame, and the Refs it hands out then work.
    const inner = await app.browser("snapshot \"iframe[title='Inner']\"\nget value f2e1");
    expect(inner).toEqual({
      isError: false,
      text: [
        "✓ snapshot \"iframe[title='Inner']\"",
        '- iframe "Inner":',
        '  - textbox "Coupon" [ref=f2e1]: "SAVE10"',
        "  - paragraph: Applied at the end.",
        "✓ get value f2e1",
        "SAVE10",
      ].join("\n"),
    });

    const pay = /button "Pay" \[ref=(f1e\d+)\]/.exec((await app.browser("snapshot")).text)![1];
    expect(await app.browser(`snapshot ${pay}\nsnapshot getByText('Applied at the end')`)).toEqual({
      isError: false,
      text: [
        `✓ snapshot ${pay}`,
        `- button "Pay" [ref=${pay}]`,
        "✓ snapshot getByText('Applied at the end')",
        "- paragraph: Applied at the end.",
      ].join("\n"),
    });
    // The top page's Refs still work after a scoped Snapshot inside a frame.
    expect(await app.browser("get text e1")).toEqual({ isError: false, text: "✓ get text e1\nTop button" });
  });

  it("shows a frame from another Site inside the target as its marked line alone, without that Site's consent", async () => {
    const { app } = await onPage("/frames/wrapped.html");

    const reply = await app.browser("snapshot body\nsnapshot \"iframe[title='Widget']\"");

    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(
      new RegExp(
        [
          "^✓ snapshot body",
          "- generic:",
          ' {2}- button "Outer button" \\[ref=e\\d+\\]',
          ' {2}- iframe "Widget" \\[no consent for other\\.test\\]',
          "✓ snapshot \"iframe\\[title='Widget'\\]\"",
          '- iframe "Widget" \\[no consent for other\\.test\\]$',
        ].join("\n"),
      ),
    );
    expect(reply.text).not.toMatch(/Widget button|Inner secret/);
  });

  it("fails for a target inside a frame without consent, as other targets do", async () => {
    const { app, firefox } = await onPage("/frames/checkout.html");

    // A locator never searches a frame without consent.
    expect((await app.browser("snapshot getByText('Secret ad text')")).text).toMatch(/nothing matches getByText\('Secret ad text'\)/);

    // A frame Ref fails once the user revokes the frame's Site.
    await app.browser("snapshot");
    const popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to read other\.test/);
    await popup.click("Allow Read for other.test");
    await popup.waitForText(/other\.test\nRevoke/);
    const buy = /button "Buy now" \[ref=(f\d+e\d+)\]/.exec((await app.browser("snapshot")).text)![1];
    expect((await app.browser(`snapshot ${buy}`)).text).toBe(`✓ snapshot ${buy}\n- button "Buy now" [ref=${buy}]`);
    await popup.click("Revoke other.test");
    await popup.waitForText(/^(?![\s\S]*other\.test\nRevoke)/);
    const revoked = await app.browser(`snapshot ${buy}`);
    expect(revoked.isError).toBe(true);
    expect(revoked.text).toMatch(new RegExp(`^✗ snapshot ${buy}\\nno Read consent for other\\.test, which a frame on this page shows`));
  });
});
