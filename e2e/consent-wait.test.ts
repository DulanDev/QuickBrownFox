import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App, its agent tab on a page of qbf.test that the user has not allowed, with steps left to wait for them. */
async function waitingApp(path = "/click/page.html"): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox, { stepsWait: true });
  await app.browser(`goto ${harness.siteUrl("qbf.test", path)}`);
  return { app, firefox, harness };
}

const COUNT = "getByRole('button', {name: 'Count'})";
const NO_READ =
  "no Read consent for qbf.test. Ask the user to allow it: they click the QuickBrownFox button " +
  "in the Firefox toolbar and choose Allow Read for qbf.test. Then try again.";

/** The popup, once it shows the request of a step that waits. */
async function requested(firefox: Firefox, request = /Test App asks to read qbf\.test/) {
  await expect.poll(() => firefox.badgeText()).toBe("1");
  const popup = await firefox.openPopup();
  await popup.waitForText(request);
  return popup;
}

/** The audit log's entries for `command`, each from its command to its result. */
async function audited(firefox: Firefox, command: string): Promise<string[]> {
  const text = await (await firefox.openPopup()).waitForText(new RegExp(`^${command} · `, "m"));
  return text.split("\n").filter((line) => line.startsWith(`${command} · `));
}

describe("a step without consent waits for the user", () => {
  it("gives the Snapshot in the same call once the user allows Read, as one audit entry", async () => {
    const { app, firefox } = await waitingApp();
    const running = app.browser("snapshot");
    const popup = await requested(firefox);

    await popup.click("Allow Read for qbf.test");

    const reply = await running;
    expect(reply.isError, reply.text).toBe(false);
    expect(reply.text).toMatch(/^✓ snapshot\n[\s\S]*button "Count"/);
    expect(await audited(firefox, "snapshot")).toEqual(["snapshot · qbf.test · ok"]);
  });

  it("acts once, when the user allows Interact, and runs the call's later steps", async () => {
    const { app, firefox } = await waitingApp();
    const running = app.browser(`click ${COUNT}\nget text`);
    const popup = await requested(firefox, /Test App asks to interact with qbf\.test/);

    await popup.click("Allow Interact this session for qbf.test");

    const reply = await running;
    expect(reply.isError, reply.text).toBe(false);
    expect(reply.text).toMatch(/Clicked 1 time/i);
  });

  it("fails at once when the user says no, and tells the agent not to ask again", async () => {
    const { app, firefox } = await waitingApp();
    const running = app.browser("get text");
    const popup = await requested(firefox);

    const pressed = Date.now();
    await popup.click("Deny qbf.test");
    const reply = await running;

    expect(Date.now() - pressed).toBeLessThan(5_000);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^✗ get text\nthe user said no to Read consent for qbf\.test.*Don't ask them again/);
    await expect.poll(() => firefox.badgeText()).toBe("");
  });

  it("never runs after Stop or Block, whatever the user allows later", async () => {
    const { app, firefox } = await waitingApp();
    const stopped = app.browser(`click ${COUNT}`);
    const popup = await requested(firefox, /Test App asks to interact with qbf\.test/);
    await popup.click("Stop all agents");
    expect((await stopped).text).toMatch(/Stopped by the user/);
    await popup.waitForText(/^Resume$/m);
    await popup.click("Resume");
    await popup.waitForText(/^Stop all agents$/m);
    await popup.click("Allow Interact always for qbf.test");
    await popup.waitForText(/qbf\.test · always/);
    expect((await app.browser("get text")).text).toMatch(/Nothing clicked/);

    await popup.click("Revoke Interact for qbf.test");
    await popup.waitForText(/Sites agents may act on\n+None\./i);
    const blocked = app.browser("get text");
    await popup.waitForText(/Test App asks to read qbf\.test/);
    await popup.fill("Block a site", "qbf.test");
    await popup.click("Block");
    expect((await blocked).text).toMatch(/^✗ get text\nqbf\.test is blocked by the user/);
  });

  it("goes by the consent of the Site the page has moved to", async () => {
    const { app, firefox, harness } = await waitingApp();
    await app.browser(`goto ${harness.siteUrl("other.test", "/text/article.html")}`);
    const allowed = app.browser("get text");
    await (await requested(firefox, /asks to read other\.test/)).click("Allow Read for other.test");
    expect((await allowed).isError).toBe(false);
    await app.browser(`goto ${harness.siteUrl("qbf.test", "/click/page.html")}`);

    const running = app.browser("get text");
    await requested(firefox);
    await app.browser(`goto ${harness.siteUrl("other.test", "/text/article.html")}`);

    expect((await running).text).toMatch(/^✓ get text\nThe quick brown fox/);
    expect((await audited(firefox, "get text"))[0]).toBe("get text · other.test · ok");
  });

  it("waits for the consent of the Site of the frame an action is in, too", async () => {
    const { app, firefox, harness } = await waitingApp();
    const first = app.browser(`click ${COUNT}`);
    await (await requested(firefox, /asks to interact with qbf\.test/)).click("Allow Interact always for qbf.test");
    expect((await first).isError).toBe(false);
    // Read consent for the frame's Site, so that its button has a Ref.
    const reading = app.browser(`goto ${harness.siteUrl("other.test", "/text/article.html")}\nget text`);
    await (await requested(firefox, /asks to read other\.test/)).click("Allow Read for other.test");
    await reading;
    const { text } = await app.browser(`goto ${harness.siteUrl("qbf.test", "/click/page.html")}\nsnapshot`);
    const [, ref] = /iframe "Other site"[\s\S]*?button [^\n]*\[(?:ref=)?(f\d+e\d+)\]/.exec(text) ?? [];
    expect(ref, text).toBeDefined();

    const running = app.browser(`click ${ref}`);
    await (await requested(firefox, /asks to interact with other\.test/)).click("Allow Interact this session for other.test");

    const reply = await running;
    expect(reply.isError, reply.text).toBe(false);
  });

  it("fails after the limit, within the time an App gives a call, and the request stays", async () => {
    const { app, firefox } = await waitingApp();
    const started = Date.now();

    // The first step's time counts too: the call as a whole waits no longer.
    const reply = await app.browser("wait 5000\nget text");

    const took = Date.now() - started;
    expect(took).toBeGreaterThan(44_000);
    expect(took).toBeLessThan(50_000);
    expect(reply.text).toBe(`✓ wait 5000\n✗ step 2 of 2 failed: get text\n${NO_READ}`);
    expect(await firefox.badgeText()).toBe("1");
  }, 120_000);
});

describe("the user's setting", () => {
  it("makes a step without consent fail at once, and lasts until they turn waiting on again", async () => {
    const { app, firefox } = await waitingApp();
    const popup = await firefox.openPopup();
    expect(await popup.text()).toMatch(/On\. On a site you have not allowed yet, an agent waits up to 45 seconds/);
    await popup.click("Don't wait");
    await popup.waitForText(/Off\. On a site you have not allowed yet, an agent's step fails at once/);

    const started = Date.now();
    const reply = await app.browser("get text");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(reply.text).toBe(`✗ get text\n${NO_READ}`);

    await popup.click("Wait for me");
    await popup.waitForText(/^Don't wait$/m);
    const running = app.browser("get text");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await popup.click("Allow Read for qbf.test");
    expect((await running).isError).toBe(false);
  });
});
