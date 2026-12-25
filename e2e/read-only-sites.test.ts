import { afterEach, describe, expect, it } from "vitest";
import { allowSharingAgain, isProcessAlive, pairThroughPopup, startHarness, type App, type Firefox, type Harness, type LaunchOptions } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const COUNT = "getByRole('button', {name: 'Count'})";
const readOnly = (site: string, where = "") =>
  new RegExp(`${site.replace(".", "\\.")}${where} is read-only: the user lets no agent act on it\\..*Only the user can lift this, in the QuickBrownFox popup\\..*don't retry until they say so`);
const IN_FRAME = ", which a frame on this page shows,";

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

/** The user types `site` into the popup's field. */
async function typeReadOnly(firefox: Firefox, site: string): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.fill("Make a site read-only", site);
  await popup.click("Make read-only");
  await popup.waitForText(new RegExp(`${site.replace(".", "\\.")} is read-only\\.`));
}

async function lift(firefox: Firefox, site: string): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.click(`Lift read-only for ${site}`);
  await popup.waitForText(/^Read-only sites\n+None\./im);
}

/** The Ref of the button in the click page's frame from other.test. */
async function buttonInFrame(app: App): Promise<string> {
  const { text } = await app.browser("snapshot");
  const [, ref] = /iframe "Other site"[\s\S]*?button [^\n]*\[(?:ref=)?(f\d+e\d+)\]/.exec(text) ?? [];
  expect(ref, text).toBeDefined();
  return ref!;
}

describe("Read-only sites", () => {
  it("takes a typed Site no agent has visited: acting there, or downloading from it, fails at once without asking, and reading needs its own consent", async () => {
    const { app, firefox, harness, url } = await onPage("/click/page.html", { stepsWait: true });
    const popup = await firefox.openPopup();
    expect(await popup.text()).toMatch(/^Read-only sites\n+None\./im);
    await popup.fill("Make a site read-only", "about:config");
    await popup.click("Make read-only");
    await popup.waitForText(/"about:config" is not a site/);
    await popup.fill("Make a site read-only", "   ");
    await popup.click("Make read-only");
    await popup.waitForText(/Type a site to make read-only, such as example\.com\./);
    await typeReadOnly(firefox, "qbf.test");

    const before = Date.now();
    const refused = await app.browser(`click ${COUNT}`);
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(readOnly("qbf.test"));
    // A subdomain is the same Site.
    expect((await app.browser(`goto ${harness.siteUrl("a.b.qbf.test", "/click/page.html")}\nscroll down`)).text).toMatch(readOnly("qbf.test"));
    // A download is judged by its URL's Site alone, whatever page the tab shows.
    const file = harness.siteUrl("qbf.test", "/download/report.csv");
    expect((await app.browser(`goto ${harness.siteUrl("other.test", "/nav/a.html")}\ndownload ${file}`)).text).toMatch(readOnly("qbf.test"));
    expect(Date.now() - before).toBeLessThan(15_000);
    expect(await firefox.badgeText()).toBe("");
    const text = await (await firefox.openPopup()).text();
    expect(text).not.toMatch(/^Requests$/im);
    expect(text).toMatch(/^click .* · qbf\.test · refused: qbf\.test is read-only/m);

    await app.browser(`goto ${url}`);
    const reading = app.browser("get text");
    await expect.poll(() => firefox.badgeText()).toBe("1");
    const asked = await firefox.openPopup();
    const request = await asked.waitForText(/Test App asks to read qbf\.test/);
    expect(request).toMatch(/^Allow Read$/m);
    expect(request).not.toMatch(/Allow Interact/);
    // As a popup drawn before the Site was read-only might still send.
    await asked.send({ type: "allow-interact", site: "qbf.test", duration: "always" });
    await asked.click("Allow Read for qbf.test");
    expect((await reading).text).toMatch(/Nothing clicked/);
    expect(await (await firefox.openPopup()).text()).toMatch(/^Sites agents may act on\n+None\./im);
  });

  it("Never, on an Interact request, ends the wait of the step that asked, for good", async () => {
    const { app, firefox } = await onPage("/click/page.html", { stepsWait: true });
    const running = app.browser(`click ${COUNT}`);
    await expect.poll(() => firefox.badgeText()).toBe("1");
    const popup = await firefox.openPopup();
    expect(await popup.text()).toMatch(/Allow Interact:\n+This session\n+Always\n+Never\n+Deny\n/);

    const pressed = Date.now();
    await popup.click("Never allow Interact for qbf.test");

    expect((await running).text).toMatch(readOnly("qbf.test"));
    expect(Date.now() - pressed).toBeLessThan(10_000);
    await expect.poll(() => firefox.badgeText()).toBe("");
    expect(await (await firefox.openPopup()).text()).toMatch(/^Read-only sites\n+qbf\.test\n+Lift$/im);
    await lift(firefox, "qbf.test");
    expect(await (await firefox.openPopup()).text()).not.toMatch(/^Requests$/im);
  });

  it("Make read-only, on a Site's row, pauses its Always grant until it is lifted, also through a time as a Blocked site", async () => {
    const started = await onPage();
    const { app, firefox, harness, url } = started;
    await allowAlways(started, "qbf.test", `click ${COUNT}`);
    await app.browser(`goto ${harness.siteUrl("other.test", "/click/page.html")}`);
    await allowAlways(started, "other.test", `click ${COUNT}`);

    const popup = await firefox.openPopup();
    await popup.click("Make read-only qbf.test");
    const text = await popup.waitForText(/^qbf\.test · always · paused$/m);
    expect(text).toMatch(/^other\.test · always$/m);
    // Elsewhere agents act as before.
    expect((await app.browser(`click ${COUNT}`)).isError).toBe(false);
    const refused = await app.browser(`goto ${url}\nget text\nclick ${COUNT}`);
    expect(refused.text).toMatch(/✓ get text\n[\s\S]*Nothing clicked/);
    expect(refused.text).toMatch(readOnly("qbf.test"));

    await lift(firefox, "qbf.test");
    expect((await app.browser(`click ${COUNT}`)).isError).toBe(false);

    await typeReadOnly(firefox, "qbf.test");
    const again = await firefox.openPopup();
    await again.fill("Block a site", "qbf.test");
    await again.click("Block");
    await again.waitForText(/Blocked qbf\.test\./);
    expect((await app.browser(`click ${COUNT}`)).text).toMatch(/qbf\.test is blocked by the user/);
    await again.click("Unblock qbf.test");
    await again.waitForText(/^Blocked sites\n+None\./im);
    expect((await app.browser(`click ${COUNT}`)).text).toMatch(readOnly("qbf.test"));
  });

  it("Make read-only is on the rows of Sites agents may read, too", async () => {
    const { app, firefox } = await onPage();
    await app.browser("get text");
    const popup = await firefox.openPopup();
    await popup.click("Allow Read for qbf.test");
    await popup.waitForText(/^Sites agents may read\n+qbf\.test\n+Revoke\n+Make read-only$/im);
    await popup.click("Make read-only qbf.test");
    await popup.waitForText(/^Read-only sites\n+qbf\.test\n+Lift$/im);
    expect((await app.browser("get text")).isError).toBe(false);
    expect((await app.browser(`click ${COUNT}`)).text).toMatch(readOnly("qbf.test"));
    expect(await firefox.badgeText()).toBe("");
  });

  it("covers a page's frames, while a read-only frame rules out only itself", async () => {
    const started = await onPage();
    const { app, firefox, harness, url } = started;
    await allowAlways(started, "qbf.test", `click ${COUNT}`);
    await app.browser(`goto ${harness.siteUrl("other.test", "/click/page.html")}`);
    await allowAlways(started, "other.test", `click ${COUNT}`);
    await app.browser(`goto ${url}`);
    const ref = await buttonInFrame(app);
    expect((await app.browser(`click ${ref}`)).isError).toBe(false);

    await typeReadOnly(firefox, "other.test");
    expect((await app.browser(`click ${ref}`)).text).toMatch(readOnly("other.test", IN_FRAME));
    expect((await app.browser(`click ${COUNT}`)).isError).toBe(false);
    // Reading the frame works as before.
    expect((await app.browser(`get text ${ref}`)).isError).toBe(false);

    await lift(firefox, "other.test");
    await typeReadOnly(firefox, "qbf.test");
    expect((await app.browser(`click ${ref}`)).text).toMatch(readOnly("qbf.test"));
    expect(await firefox.badgeText()).toBe("");
  });

  it("withdraws a dialog answer queued on the Site before, also once it is lifted, and leaves other Sites' answers", async () => {
    const started = await onPage("/dialogs/page.html");
    const { app, firefox, url } = started;
    await allowAlways(started, "qbf.test", "dialog accept");
    expect((await app.browser("dialog accept")).isError).toBe(false);

    await typeReadOnly(firefox, "other.test");
    expect((await app.browser("click getByRole('button', {name: 'Confirm'})")).text).toMatch(/confirm "Delete it\?" — accepted/);
    expect((await app.browser("dialog accept")).isError).toBe(false);
    const popup = await firefox.openPopup();
    await popup.click("Make read-only qbf.test");
    await popup.waitForText(/^qbf\.test · always · paused$/m);

    // The user sets off the page's next dialog in the agent tab, which gets the default.
    await firefox.showTab(url);
    // Firefox takes a moment to draw the tab: until then the link is not there to click.
    await expect.poll(() => firefox.clickLink("Ask in this tab").then(() => "clicked", String)).toBe("clicked");
    await expect.poll(async () => (await firefox.tabs()).find((t) => t.active)?.title).toBe("confirm: false");
    await (await firefox.openPopup()).click("Lift read-only for qbf.test");
    await expect
      .poll(async () => (await app.browser("click getByRole('button', {name: 'Confirm'})")).text)
      .toMatch(/confirm "Delete it\?" — dismissed, by default/);
  });

  it("forgets an answer queued on the Site even if the tab has moved to another Site since", async () => {
    const started = await onPage("/dialogs/page.html");
    const { app, firefox, harness, url } = started;
    await allowAlways(started, "qbf.test", "dialog accept");
    expect((await app.browser(`dialog accept\ngoto ${harness.siteUrl("other.test", "/nav/a.html")}`)).isError).toBe(false);

    await typeReadOnly(firefox, "qbf.test");
    await lift(firefox, "qbf.test");

    const reply = await app.browser(`goto ${url}\nclick getByRole('button', {name: 'Confirm'})`);
    expect(reply.text).toMatch(/confirm "Delete it\?" — dismissed, by default/);
  });

  it("refuses an action that was still waiting for its page to load when the Site became read-only", async () => {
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

    await typeReadOnly(firefox, "qbf.test");
    harness.signal("page");

    for (const reply of await Promise.all(steps)) expect(reply.text).toMatch(readOnly("qbf.test"));
    expect((await loading).isError).toBe(false);
    expect((await app.browser("get text")).text).toMatch(/No key pressed/);
    expect((await app.browser("get title")).text).toMatch(/Held page/);
  });

  it("lasts across Daemon and Firefox restarts", async () => {
    harness = await startHarness();
    const profileDir = await harness.tempDir("qbf-profile-");
    const started = await onPage("/click/page.html", { profileDir });
    const { app, firefox, url } = started;
    await allowAlways(started, "qbf.test", `click ${COUNT}`);
    await typeReadOnly(firefox, "qbf.test");

    await firefox.exit();
    const { pid } = await harness.daemonInfo();
    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid)).toBe(false);
    const restarted = await harness.launchFirefox({ profileDir });
    await app.waitForBrowser("status", (r) => !r.isError);
    await allowSharingAgain(restarted);

    const reply = await app.waitForBrowser(`goto ${url}\nclick ${COUNT}`, (r) => !/not (connected|paired)/i.test(r.text));
    expect(reply.text).toMatch(readOnly("qbf.test"));
    expect(await (await restarted.openPopup()).text()).toMatch(/^Read-only sites\n+qbf\.test\n+Lift$/im);
  });
});
