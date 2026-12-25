import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App in an agent tab on a console fixture, with the user's Read consent for qbf.test. */
async function onPage(path = "/console/page.html"): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", path)}`);
  const denied = await app.browser("console");
  expect(denied.isError).toBe(true);
  expect(denied.text).toMatch(/^✗ console\nno Read consent for qbf\.test\./);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  return { app, firefox, harness };
}

/** The output of `console` with these flags, once it matches `until`. */
async function consoleUntil(app: App, flags: string, until: RegExp): Promise<string> {
  let text = "";
  await expect
    .poll(async () => (text = (await app.browser(`console ${flags}`.trim())).text), { timeout: 15_000, interval: 250 })
    .toMatch(until);
  return text;
}

describe("console", () => {
  it("shows every level, uncaught errors and rejections, logged before the first call, and filters and clears", async () => {
    const { app, harness } = await onPage();

    const text = await consoleUntil(app, "", /thrown later/);
    const port = new URL(harness.siteUrl("qbf.test", "/")).port;
    const logs = `http://qbf\\.test:${port}/console/logs\\.js`;
    expect(text).toMatch(
      new RegExp(
        [
          "^✓ console",
          `\\[log\\] plain log 42 \\{"a":1\\} \\(${logs}:1:\\d+\\)`,
          `\\[info\\] an info \\(${logs}:2:\\d+\\)`,
          `\\[warn\\] a warning \\(${logs}:3:\\d+\\)`,
          `\\[error\\] an error \\(${logs}:4:\\d+\\)`,
          `\\[debug\\] a debug \\(${logs}:5:\\d+\\)`,
          "",
        ].join("\\n"),
      ),
    );
    expect(text).toMatch(/^\[error\] Uncaught \(in promise\) Error: nobody caught me \(http:\/\/qbf\.test:\d+\/console\/page\.html:\d+:\d+\)$/m);
    expect(text).toMatch(/^\[error\] Uncaught TypeError: thrown later \(http:\/\/qbf\.test:\d+\/console\/page\.html:\d+:\d+\)$/m);

    const errors = (await app.browser("console --errors")).text.split("\n");
    expect(errors[0]).toBe("✓ console --errors");
    expect(errors.slice(1)).toHaveLength(3);
    expect(errors.slice(1).every((line) => line.startsWith("[error] "))).toBe(true);

    expect((await app.browser("console --clear")).text).toBe("✓ console --clear\ncleared 7 console messages.");
    expect((await app.browser("console")).text).toBe("✓ console\nno console messages on this page yet");
  });

  it("drops the messages of a page the tab has navigated away from", async () => {
    const { app, harness } = await onPage();
    await consoleUntil(app, "", /thrown later/);

    await app.browser(`goto ${harness.siteUrl("qbf.test", "/console/quiet.html")}`);
    expect((await app.browser("console")).text).toBe("✓ console\nno console messages on this page yet");

    // Back to a page that logs: only its own load's messages show, once each.
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/console/page.html")}`);
    const text = await consoleUntil(app, "", /thrown later/);
    expect(text.match(/plain log/g)).toHaveLength(1);
  });

  it("keeps a page that logs thousands of lines within the buffer and output caps, saying how many were left out", async () => {
    const { app } = await onPage("/console/spam.html");
    const text = await consoleUntil(app, "", /spam done/);

    const lines = text.split("\n");
    expect(lines[0]).toBe("✓ console");
    expect(lines.at(-1)).toBe("[error] spam done (http://qbf.test:" + lines.at(-1)!.split("http://qbf.test:")[1]);
    expect(lines.at(-2)).toMatch(/^\[log\] line 2999 x+ \(/);
    expect(text).toMatch(/^\[\d+ older messages not shown: only the newest \d+ listed\. Use --errors to see errors only\]$/m);
    expect(text).toMatch(/^\[2,001 older messages of this page were let go: at most the newest 1,000 are kept\]$/m);
    expect(text.length).toBeLessThan(25_000);
    expect((await app.browser("console --errors")).text).toMatch(/\n\[error\] spam done/);
  });

  it("fails on the user's own tab, and writes each call to the Audit log", async () => {
    const { app, firefox, harness } = await onPage();
    await app.browser("console --errors");
    await firefox.openTab(harness.siteUrl("www.qbf.test", "/console/page.html"));
    const tabs = (await app.browser("tab list")).text;
    const userTab = tabs.match(/^ {2}tab (\d+)(?: \(in front\))?: Console/m)![1];

    const reply = await app.browser(`tab select ${userTab}\nconsole`);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/console works only in agent tabs: QuickBrownFox never hooks the user's own pages\./);

    const audit = await (await firefox.openPopup()).waitForText(/console --errors · qbf\.test · ok/);
    expect(audit).toMatch(/console · qbf\.test · refused: no Read consent for qbf\.test\./);
    expect(audit).toMatch(/console · qbf\.test · refused: console works only in agent tabs: QuickBrownFox never hooks the user's own pages\./);
  });

  it("records again on a page left open by an ended Session, once the App's next Session adopts its tab", async () => {
    const { app, harness } = await onPage("/console/ticking.html");
    await consoleUntil(app, "", /\[log\] tick/);
    await app.close();

    const next = await harness.connectApp("Test App");
    await next.browser(`goto ${harness.siteUrl("qbf.test", "/nav/a.html")}`);
    const listed = (await next.browser("tab list")).text;
    const id = /tab (\d+) \(agent\): Ticking/.exec(listed)?.[1];
    expect(id, listed).toBeDefined();

    await next.browser(`tab select ${id}`);

    const text = await consoleUntil(next, "", /\[log\] tick/);
    // Hooked once only: no message shows twice.
    const ticks = text.match(/tick \d+\./g)!;
    expect(ticks).toEqual([...new Set(ticks)]);
  });
});
