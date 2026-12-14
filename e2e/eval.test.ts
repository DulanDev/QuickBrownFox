import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App with its agent tab on the eval fixture on qbf.test. */
async function onPage(): Promise<{ app: App; firefox: Firefox; harness: Harness; url: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = harness.siteUrl("qbf.test", "/eval/page.html");
  expect((await app.browser(`goto ${url}`)).isError).toBe(false);
  return { app, firefox, harness, url };
}

/** Give Interact consent for qbf.test in the popup, as the user does, once an eval with eval on asked for it. */
async function allowInteract(app: App, firefox: Firefox): Promise<void> {
  expect((await app.browser('eval "1"')).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
}

/** Turn eval on or off in the popup, as the user does, reading its warning first. */
async function setEval(firefox: Firefox, on: boolean): Promise<string> {
  const popup = await firefox.openPopup();
  const before = await popup.text();
  await popup.click(on ? "Turn on eval" : "Turn off eval");
  await popup.waitForText(on ? /^Eval\n+On\./im : /^Eval\n+Off\./im);
  return before;
}

const EVAL_OFF = /eval is off\. Ask the user to turn on eval in the QuickBrownFox popup/;

describe("eval", () => {
  it("is off by default, asks for no consent, and the popup warns before the user turns it on", async () => {
    const { app, firefox } = await onPage();

    const refused = await app.browser('eval "document.title"');
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(EVAL_OFF);
    expect(await firefox.badgeText(), "eval off asks the user for no consent").toBe("");

    const popup = await setEval(firefox, true);
    expect(popup).toMatch(/^Eval\n+Off\. Agents can't run their own scripts in pages\./im);
    expect(popup).toMatch(/A script can do anything the page can/);
  });

  it("with eval on and Interact consent, runs scripts in the page's own context", async () => {
    const { app, firefox } = await onPage();
    await setEval(firefox, true);
    await allowInteract(app, firefox);

    expect(await app.browser('eval "document.title"')).toEqual({ text: '✓ eval document.title\n"Eval fixture"', isError: false });
    // The page's own variables, a var and a top-level const.
    expect((await app.browser('eval "({ answer, greeting })"')).text).toMatch(/\n\{"answer":42,"greeting":"hello from the page"\}$/);
    // Statements: the last one's value. A promise is awaited.
    expect((await app.browser('eval "var n = answer + 1; n * 2"')).text).toMatch(/\n86$/);
    expect((await app.browser("eval \"later({ ok: [1, 'two'] })\"")).text).toMatch(/\n\{"ok":\[1,"two"\]\}$/);
    // What JSON can't hold is described.
    expect((await app.browser('eval "document.getElementById(\'heading\')"')).text).toMatch(/\n\[not JSON: an element, <h1 id="heading">\]$/);
    expect((await app.browser('eval "undefined"')).text).toMatch(/\n\[not JSON: undefined\]$/);
    expect((await app.browser('eval "window"')).text).toMatch(/\n\[not JSON: the window\]$/);
    expect((await app.browser('eval "const o = {}; o.o = o; o"')).text).toMatch(/\n\[not JSON: an object JSON can't hold: [^\n]+\]$/);
    // A script can change the page, as its own scripts can.
    await app.browser("eval \"document.title = 'Changed'\"");
    expect((await app.browser("get title")).text).toMatch(/\nChanged$/);
  });

  it("reports the error a script threw, or its promise's rejection", async () => {
    const { app, firefox } = await onPage();
    await setEval(firefox, true);
    await allowInteract(app, firefox);

    const thrown = await app.browser('eval "nope()"');
    expect(thrown.isError).toBe(true);
    expect(thrown.text).toMatch(/the script threw ReferenceError: nope is not defined/);
    const rejected = await app.browser('eval "fails()"');
    expect(rejected.text).toMatch(/the script threw TypeError: the page said no/);
    expect((await app.browser("eval \"throw 'plain'\"")).text).toMatch(/the script threw "plain"/);
  });

  it("says so when the page's Content Security Policy forbids eval", async () => {
    const { app, firefox, harness } = await onPage();
    await setEval(firefox, true);
    await allowInteract(app, firefox);

    await app.browser(`goto ${harness.siteUrl("qbf.test", "/eval/csp.html")}`);
    const refused = await app.browser('eval "document.title"');
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/the page's Content Security Policy forbids eval/);
  });

  it("with eval on, still needs Interact consent and an agent tab", async () => {
    const { app, firefox, harness } = await onPage();
    await setEval(firefox, true);

    await allowInteract(app, firefox);
    expect((await app.browser('eval "1 + 1"')).text).toMatch(/\n2$/);

    await firefox.openTab(harness.siteUrl("www.qbf.test", "/eval/page.html"));
    const listed = (await app.browser("tab list")).text;
    const userTab = Number(listed.match(/tab (\d+)[^:\n]*: Eval fixture — http:\/\/www\.qbf\.test/)![1]);
    const onUserTab = await app.browser(`tab select ${userTab}\neval "document.title = 'taken'"`);
    expect(onUserTab.isError).toBe(true);
    expect(onUserTab.text).toMatch(/not one of this Session's agent tabs/);
    expect((await app.browser("get title")).text).toMatch(/\nEval fixture$/);
  });

  it("refuses the next call once the user turns it off", async () => {
    const { app, firefox } = await onPage();
    await setEval(firefox, true);
    await allowInteract(app, firefox);
    expect((await app.browser('eval "answer"')).text).toMatch(/\n42$/);

    await setEval(firefox, false);

    expect((await app.browser('eval "answer"')).text).toMatch(EVAL_OFF);
  });

  it("records a hash of the script in the audit log, never the script", async () => {
    const { app, firefox } = await onPage();
    await setEval(firefox, true);
    await allowInteract(app, firefox);
    await app.browser("eval \"'sk-secret-token-1234'.length\"");
    // The error names the script's own words: the log keeps none of it.
    expect((await app.browser('eval "sk_secret_token_5678 + 1"')).text).toMatch(/sk_secret_token_5678 is not defined/);

    const text = await (await firefox.openPopup()).waitForText(/eval \(script [0-9a-f]{8}\) · qbf\.test · ok/);
    expect(text).toMatch(/eval \(script [0-9a-f]{8}\) · qbf\.test · failed: the script threw an error, whose text the log does not keep\./);
    expect(text).not.toContain("sk-secret");
    expect(text).not.toContain("sk_secret");
    expect((await app.browser("help eval")).text).toMatch(/hash of the\s+script, never the\s+script itself/);
  });
});
