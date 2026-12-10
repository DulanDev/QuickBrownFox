import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function pairedApp(name = "Test App"): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp(name);
  await pairThroughPopup(app, firefox);
  return { app, firefox, harness };
}

describe("goto", () => {
  it("opens the page in a background tab in the App's agent tab group", async () => {
    const { app, firefox, harness } = await pairedApp("Test App");
    const before = await firefox.tabs();
    const url = harness.fixtureUrl("/nav/a.html");

    const reply = await app.browser(`goto ${url}`);

    expect(reply.text).toBe(`✓ goto ${url}\nPage A\n${url}`);
    const after = await firefox.tabs();
    expect(after).toHaveLength(before.length + 1);
    expect(after.find((t) => t.url === url)).toMatchObject({ active: false, group: "QBF - Test App", title: "Page A" });
    // The user's tab is still the one in front.
    expect(after.filter((t) => t.active)).toEqual(before.filter((t) => t.active));
  });

  it("reuses the Session's agent tab for later calls", async () => {
    const { app, firefox, harness } = await pairedApp();
    await app.browser(`goto ${harness.fixtureUrl("/nav/a.html")}`);
    const count = (await firefox.tabs()).length;

    const reply = await app.browser(`goto ${harness.fixtureUrl("/nav/b.html")}`);

    expect(reply.isError).toBe(false);
    const tabs = await firefox.tabs();
    expect(tabs).toHaveLength(count);
    expect(tabs.filter((t) => t.group === "QBF - Test App").map((t) => t.title)).toEqual(["Page B"]);
  });

  it("returns after the page has loaded", async () => {
    const { app, harness } = await pairedApp();
    const url = harness.fixtureUrl("/nav/slow.html");

    const reply = await app.browser(`goto ${url}\nget title\nget url`);

    expect(reply.text).toBe(`✓ goto ${url}\nSlow page\n${url}\n✓ get title\nSlow page\n✓ get url\n${url}`);
  });

  it("opens a new agent tab once the user has taken the old one out of the group", async () => {
    const { app, firefox, harness } = await pairedApp();
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");
    await app.browser(`goto ${a}`);
    await firefox.ungroupTab(a);

    // The taken tab is the user's now: the agent can't act on it...
    const back = await app.browser("reload");
    expect(back.text).toMatch(/^✗ reload\nthis tab is not one of this Session's agent tabs/);
    // ...but it can carry on in a new agent tab.
    const reply = await app.browser(`goto ${b}`);

    expect(reply.isError).toBe(false);
    const tabs = await firefox.tabs();
    expect(tabs.find((t) => t.url === a)).not.toHaveProperty("group");
    expect(tabs.filter((t) => t.group === "QBF - Test App").map((t) => t.url)).toEqual([b]);
  });
});

describe("back, forward and reload", () => {
  it("move through the agent tab's history and wait for each page", async () => {
    const { app, harness } = await pairedApp();
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");

    const reply = await app.browser(`goto ${a}\ngoto ${b}\nback\nget url\nforward\nget title\nreload\nget url`);

    expect(reply.isError).toBe(false);
    expect(reply.text.split("\n")).toEqual([
      `✓ goto ${a}`, "Page A", a,
      `✓ goto ${b}`, "Page B", b,
      "✓ back", "Page A", a,
      "✓ get url", a,
      "✓ forward", "Page B", b,
      "✓ get title", "Page B",
      "✓ reload", "Page B", b,
      "✓ get url", b,
    ]);
  });

  it("fails when there is no page to go back to", async () => {
    const { app, harness } = await pairedApp();
    const a = harness.fixtureUrl("/nav/a.html");

    // The new tab's blank page is not a page to go back to.
    const reply = await app.browser(`goto ${a}\nback`);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/✗ step 2 of 2 failed: back\nthere is no page to go back to\.$/);
    expect((await app.browser("get url")).text).toBe(`✓ get url\n${a}`);
  });
});

describe("get url and get title", () => {
  it("fail before the Session has a tab", async () => {
    const { app } = await pairedApp();

    const reply = await app.browser("get url");

    expect(reply.isError).toBe(true);
    expect(reply.text).toBe("✗ get url\nthis Session has no tab yet. Run `goto <url>` first.");
  });
});

describe("refusals", () => {
  it.each([
    ["about:config", /^refused: QuickBrownFox never opens about: pages\.$/],
    ["about:blank", /^refused: QuickBrownFox never opens about: pages\.$/],
    ["moz-extension://00000000-0000-0000-0000-000000000000/popup.html", /^refused: QuickBrownFox never opens extension pages\.$/],
    ["https://addons.mozilla.org/en-US/firefox/", /^refused: QuickBrownFox never opens addons\.mozilla\.org\./],
    ["file:///etc/hosts", /^refused: QuickBrownFox opens only http and https pages/],
  ])("refuses goto %s and opens no tab", async (url, error) => {
    const { app, firefox } = await pairedApp();
    const before = await firefox.tabs();

    const reply = await app.browser(`goto ${url}`);

    expect(reply.isError).toBe(true);
    const [head, ...rest] = reply.text.split("\n");
    expect(head).toBe(`✗ goto ${url}`);
    expect(rest.join("\n")).toMatch(error);
    expect(await firefox.tabs()).toEqual(before);
  });
});
