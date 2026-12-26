import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { allowSharingAgain, isProcessAlive, pairThroughPopup, startHarness, type App, type Firefox, type Harness, type LaunchOptions } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const COUNT = "getByRole('button', {name: 'Count'})";
const OFF = /interaction is off: the user lets no agent act on any page\..*Only the user can turn it on, in the QuickBrownFox popup\..*don't retry until they say so/;

interface Started {
  app: App;
  firefox: Firefox;
  harness: Harness;
  /** The page of qbf.test in the agent tab. */
  url: string;
}

/** A paired App with its agent tab on a page of qbf.test, which the user has not allowed. */
async function onPage(path = "/click/page.html", { stepsWait = false, ...launch }: { stepsWait?: boolean } & LaunchOptions = {}): Promise<Started> {
  harness ??= await startHarness();
  const firefox = await harness.launchFirefox(launch);
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox, { stepsWait });
  const url = harness.siteUrl("qbf.test", path);
  await app.browser(`goto ${url}`);
  return { app, firefox, harness, url };
}

/** The user allows agents to act on `site`, always, once `step` has asked for it. */
async function allowAlways({ app, firefox }: Started, site: string, step: string): Promise<void> {
  expect((await app.browser(step)).text).toContain(`no Interact consent for ${site}`);
  const popup = await firefox.openPopup();
  await popup.click(`Allow Interact always for ${site}`);
  await popup.waitForText(new RegExp(`^${site.replace(".", "\\.")} · always$`, "m"));
}

async function turnOff(firefox: Firefox): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.click("Turn off interaction");
  await popup.waitForText(/^Interaction\n+Off\. /im);
}

async function turnOn(firefox: Firefox): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.click("Turn on interaction");
  await popup.waitForText(/^Interaction\n+On\. /im);
}

describe("the Interaction switch", () => {
  it("is on at first; off, it refuses an allowed action at once without asking, and on again the same action works", async () => {
    const started = await onPage();
    const { app, firefox } = started;
    expect(await (await firefox.openPopup()).text()).toMatch(/^Interaction\n+On\. /im);
    await allowAlways(started, "qbf.test", `click ${COUNT}`);
    // Steps wait for the user again, so that a refusal at once is the switch's.
    await (await firefox.openPopup()).click("Wait for me");

    await turnOff(firefox);

    const before = Date.now();
    const refused = await app.browser(`click ${COUNT}`);
    expect(Date.now() - before).toBeLessThan(5_000);
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(OFF);
    expect(await firefox.badgeText()).toBe("");
    const off = await (await firefox.openPopup()).text();
    expect(off).not.toMatch(/^Requests$/im);
    expect(off).toMatch(/^qbf\.test · always · paused$/m);
    expect(off).toMatch(/^click .* · qbf\.test · refused: interaction is off/m);
    expect((await app.browser("get text")).text).toMatch(/Nothing clicked/);

    await turnOn(firefox);
    expect(await (await firefox.openPopup()).text()).toMatch(/^qbf\.test · always$/m);
    const clicked = await app.browser(`click ${COUNT}\nget text`);
    expect(clicked.isError, clicked.text).toBe(false);
    expect(clicked.text).toMatch(/Clicked 1 time/i);
  });

  it("refuses every command that acts, in a frame too, and lets agents read and open pages as before", async () => {
    const started = await onPage();
    const { app, firefox, harness, url } = started;
    const other = harness.siteUrl("other.test", "/click/page.html");
    await allowAlways(started, "qbf.test", `click ${COUNT}`);
    await app.browser(`goto ${other}`);
    await allowAlways(started, "other.test", `click ${COUNT}`);
    await (await firefox.openPopup()).click("Turn on eval");
    const { text } = await app.browser(`goto ${url}\nsnapshot`);
    const [, inFrame] = /iframe "Other site"[\s\S]*?button [^\n]*\[(?:ref=)?(f\d+e\d+)\]/.exec(text) ?? [];
    expect(inFrame, text).toBeDefined();
    const folder = await harness.tempDir("qbf-upload-");
    const file = join(folder, "a.txt");
    await writeFile(file, "a");
    await writeFile(join(harness.home, "upload-folders.json"), JSON.stringify({ folders: [folder] }));
    // They act while interaction is on, the script and the frame's button included.
    expect((await app.browser(`click ${inFrame}\neval "1 + 1"`)).isError).toBe(false);

    await turnOff(firefox);

    for (const step of [
      `click ${COUNT}`,
      `click ${inFrame}`,
      `dblclick ${COUNT}`,
      `hover ${COUNT}`,
      `drag ${COUNT} body`,
      `fill ${COUNT} "x"`,
      `type ${COUNT} "x"`,
      "press Enter",
      `select ${COUNT} "x"`,
      `check ${COUNT}`,
      `uncheck ${COUNT}`,
      "scroll down",
      `upload ${COUNT} "${file}"`,
      `download ${harness.siteUrl("qbf.test", "/download/report.csv")}`,
      `download ${COUNT}`,
      "dialog accept",
      `eval "1 + 1"`,
    ]) {
      const reply = await app.browser(step);
      expect(reply.isError, step).toBe(true);
      expect(reply.text, reply.text).toMatch(OFF);
    }
    expect(await firefox.badgeText()).toBe("");

    for (const step of ["get text", "snapshot", "screenshot", "reload", `goto ${other}`, "get text", "back", "forward", "tab list"]) {
      const reply = await app.browser(step);
      expect(reply.isError, `${step}: ${reply.text}`).toBe(false);
    }
  });

  it("fails a step that waits for Interact consent at once, and takes its request away for good", async () => {
    const { app, firefox } = await onPage("/click/page.html", { stepsWait: true });
    const running = app.browser(`click ${COUNT}`);
    await expect.poll(() => firefox.badgeText()).toBe("1");

    const pressed = Date.now();
    await turnOff(firefox);

    expect((await running).text).toMatch(OFF);
    expect(Date.now() - pressed).toBeLessThan(10_000);
    await expect.poll(() => firefox.badgeText()).toBe("");
    await turnOn(firefox);
    expect(await (await firefox.openPopup()).text()).not.toMatch(/^Requests$/im);
  });

  it("leaves a step waiting for Read consent, whose request then offers only Allow Read and Deny", async () => {
    const { app, firefox } = await onPage("/click/page.html", { stepsWait: true });
    const running = app.browser("get text");
    await expect.poll(() => firefox.badgeText()).toBe("1");
    expect(await (await firefox.openPopup()).text()).toMatch(/^Allow Interact$/m);

    await turnOff(firefox);

    const popup = await firefox.openPopup();
    const text = await popup.waitForText(/Test App asks to read qbf\.test/);
    expect(text).toMatch(/^Allow Read$/m);
    expect(text).toMatch(/^Deny$/m);
    expect(text).not.toMatch(/Allow Interact/);
    await popup.click("Allow Read for qbf.test");
    const reply = await running;
    expect(reply.isError, reply.text).toBe(false);
  });

  it("withdraws a dialog answer queued before, also once it is on again", async () => {
    const started = await onPage("/dialogs/page.html");
    const { app, firefox, url } = started;
    await allowAlways(started, "qbf.test", "dialog accept");
    expect((await app.browser("dialog accept")).isError).toBe(false);

    await turnOff(firefox);

    // The user sets off the page's next dialog in the agent tab, which gets the default.
    await firefox.showTab(url);
    // Firefox takes a moment to draw the tab: until then the link is not there to click.
    await expect.poll(() => firefox.clickLink("Ask in this tab").then(() => "clicked", String)).toBe("clicked");
    await expect.poll(async () => (await firefox.tabs()).find((t) => t.active)?.title).toBe("confirm: false");
    await turnOn(firefox);
    expect((await app.browser("click getByRole('button', {name: 'Confirm'})")).text).toMatch(/confirm "Delete it\?" — dismissed, by default/);
  });

  it("withdraws a queued answer from a page the agent then goes back to", async () => {
    const started = await onPage("/dialogs/page.html");
    const { app, firefox, harness, url } = started;
    await allowAlways(started, "qbf.test", "dialog accept");
    // The page keeps its state, the answer included, in Firefox's back-forward cache.
    expect((await app.browser(`dialog accept\ngoto ${harness.siteUrl("qbf.test", "/nav/a.html")}`)).isError).toBe(false);

    await turnOff(firefox);

    expect((await app.browser("back")).isError).toBe(false);
    await firefox.showTab(url);
    await expect.poll(() => firefox.clickLink("Ask in this tab").then(() => "clicked", String)).toBe("clicked");
    await expect.poll(async () => (await firefox.tabs()).find((t) => t.active)?.title).toBe("confirm: false");
  });

  it("refuses an action that was still waiting for its page to load when it went off", async () => {
    const started = await onPage();
    const { app, firefox, harness } = started;
    await allowAlways(started, "qbf.test", `click ${COUNT}`);
    await (await firefox.openPopup()).click("Turn on eval");
    const held = harness.siteUrl("qbf.test", "/nav/held.html");
    const loading = app.browser(`goto ${held}`);
    await expect.poll(async () => (await firefox.tabs()).some((t) => t.url === held)).toBe(true);
    const steps = ["press Enter", "scroll down", 'eval "document.title = 1"'].map((step) => app.browser(step));
    // Time for the steps to pass their first check, and wait for the page.
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    await turnOff(firefox);
    harness.signal("page");

    for (const reply of await Promise.all(steps)) expect(reply.text).toMatch(OFF);
    expect((await loading).isError).toBe(false);
    expect((await app.browser("get text")).text).toMatch(/No key pressed/);
    expect((await app.browser("get title")).text).toMatch(/Held page/);
  });

  it("stays off after Daemon and Firefox restarts", async () => {
    harness = await startHarness();
    const profileDir = await harness.tempDir("qbf-profile-");
    const started = await onPage("/click/page.html", { profileDir });
    const { app, firefox, url } = started;
    await allowAlways(started, "qbf.test", `click ${COUNT}`);
    await turnOff(firefox);

    await firefox.exit();
    const { pid } = await harness.daemonInfo();
    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid)).toBe(false);
    const restarted = await harness.launchFirefox({ profileDir });
    await app.waitForBrowser("status", (r) => !r.isError);
    await allowSharingAgain(restarted);

    const reply = await app.waitForBrowser(`goto ${url}\nclick ${COUNT}`, (r) => !/not (connected|paired)/i.test(r.text));
    expect(reply.text).toMatch(OFF);
    expect(await (await restarted.openPopup()).text()).toMatch(/^Interaction\n+Off\. /im);
  });
});
