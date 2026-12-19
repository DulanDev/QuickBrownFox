import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App with Interact consent for qbf.test, its agent tab on a focus fixture page, in the background. */
async function onPage(page: string): Promise<{ app: App; firefox: Firefox; url: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = harness.siteUrl("qbf.test", `/focus/${page}`);
  await app.browser(`goto ${url}`);
  expect((await app.browser("press Escape")).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  // The consent request pressed nothing, but start from a fresh page all the same.
  await app.browser(`goto ${url}`);
  return { app, firefox, url };
}

/** The output of one step that should succeed, without its `✓` line. */
async function output(app: App, line: string): Promise<string> {
  const reply = await app.browser(line);
  expect(reply.isError, reply.text).toBe(false);
  return reply.text.split("\n").slice(1).join("\n");
}

/** Each step, and the events the page gets from it in a tab in front, where Firefox sends them itself. */
const STEPS: [step: string, events: string[]][] = [
  ["fill getByLabel('First') one", ["focus first>none @first", "focusin first>none @first", "change first @first"]],
  ["type getByLabel('Second') two", ["blur first>second @body", "focusout first>second @body", "focus second>first @second", "focusin second>first @second", "change second @second"]],
  ["press Tab", ["blur second>third @body", "focusout second>third @body", "focus third>second @third", "focusin third>second @third"]],
  ["select getByLabel('Size') Large", ["blur third>size @body", "focusout third>size @body", "focus size>third @size", "focusin size>third @size", "change size @size"]],
  ["click getByRole('button', {name: 'Go'})", ["blur size>go @body", "focusout size>go @body", "focus go>size @go", "focusin go>size @go"]],
  ["fill getByLabel('Shadow one') a", ["blur go>host @body", "focusout go>host @body", "focus shadow-one>go @host", "focusin shadow-one>go @host", "change shadow-one @host"]],
  ["fill getByLabel('Shadow two') b", ["blur shadow-one>shadow-two @body", "focusout shadow-one>shadow-two @body", "focus shadow-two>shadow-one @host", "focusin shadow-two>shadow-one @host", "change shadow-two @host"]],
  ["fill getByLabel('Inner one') a", ["blur shadow-two>none @body", "focusout shadow-two>none @body", "focus inner-one>none @inner-one", "focusin inner-one>none @inner-one", "change inner-one @inner-one"]],
  ["fill getByLabel('Inner two') b", ["blur inner-one>inner-two @body", "focusout inner-one>inner-two @body", "focus inner-two>inner-one @inner-two", "focusin inner-two>inner-one @inner-two", "change inner-two @inner-two"]],
  ["fill getByLabel('First') again", ["blur inner-two>none @body", "focusout inner-two>none @body", "focus first>none @first", "focusin first>none @first", "change first @first"]],
];

describe("focus events", () => {
  it("in a background tab are those of a tab in front, where each comes once", async () => {
    const { app, firefox, url } = await onPage("page.html");
    const run = async () => {
      const seen: [string, string[]][] = [];
      let before = 0;
      for (const [step] of STEPS) {
        await output(app, step);
        const lines = (await output(app, "get text #log")).split("\n").filter((line) => line !== "" && line !== "(empty)");
        seen.push([step, lines.slice(before)]);
        before = lines.length;
      }
      return seen;
    };

    const background = await run();
    await output(app, `goto ${url}`);
    await firefox.showTab(url);
    const front = await run();

    expect(front).toEqual(STEPS);
    expect(background).toEqual(STEPS);
  });

  it("let a page in a background tab check, format and save each field once, when the agent leaves it", async () => {
    const { app, firefox, url } = await onPage("form.html");

    await output(app, "fill getByLabel('Amount') 1234.5");
    expect(await output(app, "get value getByLabel('Amount')")).toBe("1234.5");
    await output(app, "fill getByLabel('Email') ada");
    expect(await output(app, "get value getByLabel('Amount')")).toBe("1,234.50");
    await output(app, "type getByLabel('Title') Countess");
    expect(await output(app, "get text #email-error")).toBe("Email needs an @ (check 1)");
    // The button sees the field saved, not about to be.
    await output(app, "click getByRole('button', {name: 'Send'})");
    expect(await output(app, "get text #status")).toBe("sent 1,234.50, Email needs an @ (check 1), saved Countess (save 1)");

    // The user looks in while a field has focus, and goes: the page checks it when they leave, as in any tab.
    await output(app, "fill getByLabel('Email') ada@example.com");
    await firefox.showTab(url);
    expect(await output(app, "get text #email-error")).toBe("Email needs an @ (check 1)");
    await firefox.openTab(harness!.siteUrl("other.test", "/index.html"));
    await app.waitForBrowser("get text #email-error", (r) => r.text.endsWith("Email is fine (check 2)"));
    // The page knows the field lost focus then: moving on tells it nothing new.
    await output(app, "fill getByLabel('Title') Lady");
    expect(await output(app, "get text #email-error")).toBe("Email is fine (check 2)");
    expect(await output(app, "get text #saves")).toBe("saved Countess (save 1)");
  });

  it("reach the page in a background tab when the page itself gave focus, or moves it", async () => {
    const { app } = await onPage("form.html");

    // Amount had focus when the page loaded.
    await output(app, "press Tab");
    expect(await output(app, "get text #amount-error")).toBe("Amount is required");

    // The page ends the edit on Enter by taking focus off the field.
    await output(app, "type getByLabel('Nickname') Ada\npress Enter");
    expect(await output(app, "get text #nickname-saved")).toBe("saved Ada");

    // The page opens a search box and moves focus into it.
    await output(app, "click getByRole('button', {name: 'Find'})");
    expect(await output(app, "get text #suggestions")).toBe("suggestions: cats, dogs");
  });
});
