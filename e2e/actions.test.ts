import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const button = (name: string) => `getByRole('button', {name: '${name}'})`;

/** A paired App with Interact consent for qbf.test, its agent tab on the actions fixture. */
async function onPage(): Promise<App> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/actions/page.html")}`);
  expect((await app.browser(`click ${button("Double")}`)).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  return app;
}

/** The status line the fixture writes each action into. */
async function status(app: App): Promise<string> {
  const reply = await app.browser("get text #status");
  expect(reply.isError).toBe(false);
  return reply.text.replace(/^✓ get text #status\n/, "");
}

/** The Ref the Snapshot gives the line that matches `line`. */
function refOf(snapshot: string, line: RegExp): string {
  const found = snapshot.split("\n").find((l) => line.test(l));
  const ref = found && /\[ref=(\w+)\]/.exec(found)?.[1];
  if (!ref) throw new Error(`no Ref for ${line} in:\n${snapshot}`);
  return ref;
}

describe("actionability", () => {
  it("fails on a hidden element, a disabled button and a covered button, saying why, after a short wait", async () => {
    const app = await onPage();
    const vanishing = refOf((await app.browser("snapshot")).text, /button "Vanishing"/);
    await app.browser(`click ${button("Hide the vanishing button")}`);

    const started = Date.now();
    const hidden = await app.browser(`click ${vanishing}`);
    const waited = Date.now() - started;

    expect(hidden).toEqual({
      text: `✗ click ${vanishing}\n${vanishing} is not visible: waited 3 s for it to show. Run \`snapshot\` to see what the page shows now.`,
      isError: true,
    });
    expect(waited).toBeGreaterThanOrEqual(3_000);
    expect(waited).toBeLessThan(10_000);

    const disabled = await app.browser(`click ${button("Disabled")}`);
    expect(disabled.isError).toBe(true);
    expect(disabled.text).toMatch(new RegExp(`^✗ click ${escape(button("Disabled"))}\\n${escape(button("Disabled"))} is disabled: waited 3 s`));

    const covered = await app.browser(`click ${button("Under the banner")}`);
    expect(covered).toEqual({
      text:
        `✗ click ${button("Under the banner")}\n${button("Under the banner")} is covered by div "Cookie banner", which would get the pointer instead. ` +
        "Close or dismiss it first (run `find` or `snapshot` for its button), then try again.",
      isError: true,
    });
    // None of them got the click, nor did the banner.
    expect(await status(app)).toBe("Nothing yet");
  });

  it("clicks an element that shows shortly after the step starts", async () => {
    const app = await onPage();

    const reply = await app.browser(`click ${button("Reveal in a moment")}\nclick ${button("Latecomer")}`);

    expect(reply.text).toBe(`✓ click ${button("Reveal in a moment")}\n✓ click ${button("Latecomer")}`);
    expect(await status(app)).toBe("late clicked");
  });

  it("toggles a custom-styled checkbox whose input is hidden by clicking its label", async () => {
    const app = await onPage();
    const box = "getByRole('checkbox', {name: 'Newsletter'})";

    expect((await app.browser(`click ${box}`)).text).toBe(`✓ click ${box}`);
    expect(await status(app)).toBe("Newsletter checked");
    expect((await app.browser(`get value ${box}`)).text).toBe(`✓ get value ${box}\nchecked`);

    expect((await app.browser(`click ${box}`)).text).toBe(`✓ click ${box}`);
    expect(await status(app)).toBe("Newsletter unchecked");
  });
});

describe("dblclick and hover", () => {
  it("dblclick fires two clicks and a dblclick", async () => {
    const app = await onPage();

    const reply = await app.browser(`dblclick ${button("Double")}`);

    expect(reply).toEqual({ text: `✓ dblclick ${button("Double")}`, isError: false });
    expect(await status(app)).toBe("Double: click:1 click:2 dblclick:2");
  });

  it("hover opens a hover menu, whose item can then be clicked; a covered element can't be hovered", async () => {
    const app = await onPage();
    const laptops = "getByRole('link', {name: 'Laptops'})";
    expect((await app.browser(`get count ${laptops}`)).text).toBe(`✓ get count ${laptops}\n0`);

    const reply = await app.browser(`hover ${button("Products")}\nclick ${laptops}`);

    expect(reply.text).toBe(`✓ hover ${button("Products")}\n✓ click ${laptops}`);
    expect(await status(app)).toBe("Laptops clicked");
    expect((await app.browser(`hover ${button("Under the banner")}`)).text).toMatch(/is covered by div "Cookie banner"/);
    // Hover needs no enabled element.
    expect((await app.browser(`hover ${button("Disabled")}`)).text).toBe(`✓ hover ${button("Disabled")}`);
  });

  it("help documents dblclick, hover and the checks", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    for (const name of ["click", "dblclick", "hover"]) {
      const reply = await app.browser(`help ${name}`);
      expect(reply.isError).toBe(false);
      expect(reply.text).toMatch(new RegExp(`^✓ help ${name}\\nUsage: ${name} <target>\\n`));
      expect(reply.text).toMatch(/attached, visible, enabled and not covered/);
      expect(reply.text).toMatch(/up to\n?\s*3 s/);
      expect(reply.text).toMatch(/covered by div "Cookie banner"/);
      expect(reply.text).toMatch(/Interact consent/);
    }
    expect((await app.browser("help click")).text).toMatch(/through its label/);
    expect((await app.browser("help hover")).text).toMatch(/CSS :hover/);
    const list = (await app.browser("help")).text;
    expect(list).toMatch(/\n {2}dblclick +Double-click an element/);
    expect(list).toMatch(/\n {2}hover +Move the pointer onto an element/);
  });
});

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
