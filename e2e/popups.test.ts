import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const GROUP = "QBF - Test App";
const link = (name: string) => `getByRole('link', {name: '${name}'})`;
const button = (name: string) => `getByRole('button', {name: '${name}'})`;

/** A paired App, with its agent tab on a fixture page on qbf.test, and Interact consent for qbf.test, given always. */
async function onPage(path = "/after/popups.html"): Promise<{ app: App; firefox: Firefox; harness: Harness; url: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = harness.siteUrl("qbf.test", path);
  await app.browser(`goto ${url}`);
  expect((await app.browser("click h1")).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  return { app, firefox, harness, url };
}

/** The id of the one tab a step says it opened, on `url`. */
function openedTab(text: string, url: string): string {
  const lines = text.split("\n").filter((l) => l.startsWith("opened tab "));
  expect(lines, text).toHaveLength(1);
  const id = /^opened tab (\d+) \(agent\): /.exec(lines[0]!)?.[1];
  expect(lines[0]!.endsWith(` — ${url}`), text).toBe(true);
  if (id === undefined) throw new Error(`no agent tab in: ${text}`);
  return id;
}

/** What the /referrer page in the tab shows: the Referer its request came with. Then goes back to the first tab. */
async function referrerIn(app: App, tab: string, back: string): Promise<string> {
  const reply = await app.browser(`tab select ${tab}\nwait #referrer\nget text #referrer\ntab select ${back}`);
  expect(reply.isError, reply.text).toBe(false);
  return /✓ get text #referrer\n(.*)/.exec(reply.text)![1]!;
}

async function currentTab(app: App): Promise<string> {
  return /^\* tab (\d+)/m.exec((await app.browser("tab list")).text)![1]!;
}

describe("a link with a target", () => {
  it("opens as a user's click would open it: with the page's referrer, or none if the link says so", async () => {
    const { app, harness, url } = await onPage();
    const first = await currentTab(app);
    const at = (query: string) => harness.siteUrl("qbf.test", `/referrer?${query}`);

    const plain = openedTab((await app.browser(`click ${link("Plain")}`)).text, at("plain"));
    expect(await referrerIn(app, plain, first)).toBe(url);
    const quiet = openedTab((await app.browser(`click ${link("Quiet")}`)).text, at("quiet"));
    expect(await referrerIn(app, quiet, first)).toBe("none");
    // Another origin learns only where the link was, as Firefox does by default.
    const sister = openedTab((await app.browser(`click ${link("Sister")}`)).text, harness.siteUrl("www.qbf.test", "/referrer?sister"));
    expect(await referrerIn(app, sister, first)).toBe(harness.siteUrl("qbf.test", "/"));
  });

  it("opens from a page left open by an ended Session, once the App's next Session adopts its tab", async () => {
    const { app, harness } = await onPage();
    await app.close();

    const next = await harness.connectApp("Test App");
    await next.browser(`goto ${harness.siteUrl("qbf.test", "/nav/a.html")}`);
    const listed = (await next.browser("tab list")).text;
    const id = /tab (\d+) \(agent\): Popups/.exec(listed)?.[1];
    expect(id, listed).toBeDefined();

    const reply = await next.browser(`tab select ${id}\nclick ${link("Plain")}`);

    openedTab(reply.text, harness.siteUrl("qbf.test", "/referrer?plain"));
  });

  it("never passes a page on another Site off as the target's own", async () => {
    const { app, firefox, harness } = await onPage();
    const first = await currentTab(app);
    const shown = async (tab: string) => (await app.browser(`tab select ${tab}\nwait #cookie\nget text #cookie\ntab select ${first}`)).text;
    const away = harness.siteUrl("other.test", "/referrer?away");

    // The first visits leave a cookie that only each Site's own pages may send.
    for (const name of ["Plain", "Sister", "Away"]) await app.browser(`click ${link(name)}`);
    const other = openedTab((await app.browser(`click ${link("Away")}`)).text, away);
    await shown(other);
    const popup = await firefox.openPopup();
    await popup.click("Allow Read for other.test");
    await popup.waitForText(/Sites agents may read\n+other\.test/i);

    // As from a user's click on another site's link: without the cookie.
    expect(await shown(other)).toMatch(/#cookie\nnone\n/);
    const plain = openedTab((await app.browser(`click ${link("Plain")}`)).text, harness.siteUrl("qbf.test", "/referrer?plain"));
    expect(await shown(plain)).toMatch(/#cookie\nvisited=yes\n/);
    const sister = openedTab((await app.browser(`click ${link("Sister")}`)).text, harness.siteUrl("www.qbf.test", "/referrer?sister"));
    expect(await shown(sister)).toMatch(/#cookie\nvisited=yes\n/);
  });

  it("opens from a closed shadow root and from a frame", async () => {
    const { app, harness } = await onPage();

    openedTab((await app.browser(`click ${link("In a closed shadow root")}`)).text, harness.siteUrl("qbf.test", "/referrer?closed"));
    openedTab((await app.browser(`click ${link("Inside link")}`)).text, harness.siteUrl("qbf.test", "/referrer?inside"));
  });

  it("reuses the tab of a named window, until the user takes that tab", async () => {
    const { app, firefox, harness } = await onPage();
    const one = harness.siteUrl("qbf.test", "/referrer?one");
    const two = harness.siteUrl("qbf.test", "/referrer?two");

    const tab = openedTab((await app.browser(`click ${link("Help one")}`)).text, one);
    expect(openedTab((await app.browser(`click ${link("Help two")}`)).text, two)).toBe(tab);
    await expect.poll(async () => (await firefox.tabs()).map((t) => t.url)).not.toContain(one);

    await expect.poll(async () => (await firefox.tabs()).map((t) => t.url)).toContain(two);
    await firefox.ungroupTab(two);
    expect(openedTab((await app.browser(`click ${link("Help one")}`)).text, one)).not.toBe(tab);
    expect((await firefox.tabs()).map((t) => t.url)).toContain(two);
  });

  it("sends the referrer with the link's own page only, and never opens a link that needs its opener", async () => {
    const { app, harness } = await onPage();
    const first = await currentTab(app);

    const help = openedTab((await app.browser(`click ${link("Help two")}`)).text, harness.siteUrl("qbf.test", "/referrer?two"));
    await app.browser(`tab select ${help}\nwait #referrer\ntab select ${first}`);
    // Only a move within the page the tab shows: nothing is requested.
    await app.browser(`click ${link("Part of help")}`);
    const after = await app.browser(`tab select ${help}\ngoto ${harness.siteUrl("www.qbf.test", "/referrer?after")}\nget text #referrer\ntab select ${first}`);
    expect(after.text).toMatch(/get text #referrer\nnone\n/);

    expect((await app.browser(`click ${link("With opener")}`)).text).toMatch(/\npopup blocked: [^\n]*signin\.html/);
  });

  it("opens nothing when the page cancels the click, or goes to a page QuickBrownFox never opens", async () => {
    const { app, firefox } = await onPage();
    const before = (await firefox.tabs()).length;

    expect((await app.browser(`click ${link("Cancelled")}`)).text).toBe(`✓ click ${link("Cancelled")}`);
    expect((await app.browser(`click ${link("Add-ons")}`)).text).toMatch(/\npopup not opened: refused: QuickBrownFox never opens addons\.mozilla\.org/);
    expect((await firefox.tabs()).length).toBe(before);
  });

  it("never opens a Blocked site", async () => {
    const { app, firefox } = await onPage();
    const popup = await firefox.openPopup();
    await popup.fill("Block a site", "other.test");
    await popup.click("Block");
    await popup.waitForText(/other\.test/);
    const before = (await firefox.tabs()).length;

    expect((await app.browser(`click ${link("Away")}`)).text).toMatch(/\npopup not opened: other\.test is blocked by the user/);
    expect((await firefox.tabs()).length).toBe(before);
  });

  it("leaves no blank tab behind when the link is a file to download", async () => {
    const { app, firefox, harness } = await onPage();
    const before = (await firefox.tabs()).length;

    const reply = await app.browser(`download ${link("Report")}`);

    expect(reply.isError, reply.text).toBe(false);
    expect(reply.text).toContain(harness.siteUrl("qbf.test", "/download/report.csv"));
    await expect.poll(async () => (await firefox.tabs()).length).toBe(before);
  });

  it("sends no referrer from a page whose header asks for none", async () => {
    const { app, harness } = await onPage("/private/after/popups.html");
    const first = await currentTab(app);

    const tab = openedTab((await app.browser(`click ${link("Plain")}`)).text, harness.siteUrl("qbf.test", "/referrer?plain"));

    expect(await referrerIn(app, tab, first)).toBe("none");
  });
});

describe("keys and forms", () => {
  it("opens what Enter activates: a focused link, a focused button", async () => {
    const { app, harness } = await onPage();

    const onLink = await app.browser(`press ${link("Plain")} Enter`);
    openedTab(onLink.text, harness.siteUrl("qbf.test", "/referrer?plain"));
    const focused = await app.browser("press Enter");
    openedTab(focused.text, harness.siteUrl("qbf.test", "/referrer?plain"));
    const onButton = await app.browser(`press ${button("Open alone")} Enter`);
    openedTab(onButton.text, harness.siteUrl("qbf.test", "/referrer?alone"));
  });

  it("opens the results of a GET form with a target, with what the form sends", async () => {
    const { app, harness } = await onPage();

    const reply = await app.browser(`fill getByLabel('Search') "red fox & co" --submit`);

    // The step never shows what was typed.
    const tab = openedTab(reply.text, harness.siteUrl("qbf.test", "/referrer?q=***&go=1"));
    expect((await app.browser(`tab select ${tab}\nwait #query\nget text #query`)).text).toMatch(/\?q=red\+fox\+&\+co&go=1$/);
  });

  it("says so when a form that posts its data can't open its window", async () => {
    const { app, firefox, harness } = await onPage();
    const before = (await firefox.tabs()).length;

    const reply = await app.browser(`fill getByLabel('Order') "secret order" --submit`);

    expect(reply.isError).toBe(false);
    expect(reply.text).toContain(`\npopup blocked: the page asked for a new window for ${harness.siteUrl("qbf.test", "/upload-echo")}, and Firefox's popup blocker stopped it.`);
    expect(reply.text.split("\n").slice(1).join("\n")).not.toContain("secret order");
    expect((await firefox.tabs()).length).toBe(before);
  });
});

describe("window.open", () => {
  it("opens a window the page asks for with noopener, as it expects nothing back", async () => {
    const { app, firefox, harness } = await onPage();
    const alone = harness.siteUrl("qbf.test", "/referrer?alone");

    openedTab((await app.browser(`click ${button("Open alone")}`)).text, alone);

    await expect.poll(async () => (await firefox.tabs()).find((t) => t.url === alone)?.group).toBe(GROUP);
  });

  it("says in the next action's step that a window was blocked after the last one", async () => {
    const { app, harness } = await onPage();

    expect((await app.browser(`click ${button("Open slowly")}`)).text).toBe(`✓ click ${button("Open slowly")}`);
    const next = await app.browser("wait 2500\nclick h1");

    expect(next.text).toContain(`\npopup blocked after the last action: the page asked for a new window for ${harness.siteUrl("qbf.test", "/referrer?slow")}, `);
  });

  it("says so too for a download, and for a window a frame of the page's own asks for", async () => {
    const { app, harness } = await onPage();

    const file = await app.browser(`download ${button("Get the file")}`);
    expect(file.isError).toBe(true);
    expect(file.text).toMatch(/started no download.*Firefox's popup blocker stopped a new window.*allow pop-ups/s);
    const inner = await app.browser(`click ${button("Through the frame")}`);
    expect(inner.text).toContain(`popup blocked: the page asked for a new window for ${harness.siteUrl("qbf.test", "/referrer?inner")}, `);
  });

  it("says Firefox blocked a sign-in popup, and the popup works once the user allows it", async () => {
    const { app, firefox, harness, url } = await onPage();
    const signin = harness.siteUrl("qbf.test", "/after/signin.html");
    const first = await currentTab(app);

    const blocked = await app.browser(`click ${button("Sign in")}\nget text #status`);

    expect(blocked.isError).toBe(false);
    expect(blocked.text).toContain(`\npopup blocked: the page asked for a new window for ${signin}, and Firefox's popup blocker stopped it.`);
    expect(blocked.text).toMatch(/ask the user to allow pop-ups for this site in Firefox/);
    expect(blocked.text).toMatch(/run the step again.*`tab list`/);
    // The page is told the truth: it may offer another way in.
    expect(blocked.text).toMatch(/The popup did not open$/);

    await firefox.allowPopups(url);
    // Firefox opens the window as soon as the user allows it; the page gets hold of it by its name.
    expect((await app.browser(`click ${button("Sign in")}`)).text).not.toMatch(/popup blocked/);
    const list = await app.waitForBrowser("tab list", (r) => r.text.includes(signin));
    const tab = /tab (\d+) \(agent[^\n]* — [^\n]*signin\.html/.exec(list.text)![1]!;

    // The popup reports to the page that opened it, which closes it.
    const signedIn = await app.browser(`tab select ${tab}\nclick ${button("Ada")}\ntab select ${first}\nwait --text "Signed in as Ada"`);
    expect(signedIn.isError, signedIn.text).toBe(false);
    await expect.poll(async () => (await firefox.tabs()).some((t) => t.url === signin)).toBe(false);
    // A window the page fills itself works too, as it does for the user.
    expect((await app.browser(`click ${button("Write")}\nget text #status`)).text).toMatch(/\nWrote Preview, opener true$/);
  });
});

describe("without an agent's action", () => {
  it("a page can't open tabs on its own, nor when the agent only reads it or hovers", async () => {
    const { app, firefox, harness } = await onPage();
    const before = (await firefox.tabs()).length;

    await app.browser(`goto ${harness.siteUrl("qbf.test", "/after/pushy.html")}`);
    await app.browser("snapshot\nget text h1\nwait 1000\nhover #menu\nwait 500");
    // A click that fails lets the page open nothing either.
    expect((await app.browser("click #off")).text).toMatch(/disabled/);

    expect(Number((await app.browser("get text #tries")).text.split("\n").at(-1))).toBeGreaterThan(1);
    expect((await firefox.tabs()).length).toBe(before);
  });

  it("an ad from another site can't use the agent's click on the page around it", async () => {
    const { app, firefox } = await onPage("/after/with-ad.html");
    const before = (await firefox.tabs()).length;

    expect((await app.browser(`click #stay\nclick #stay\nclick #stay`)).text).toBe("✓ click #stay\n✓ click #stay\n✓ click #stay");
    expect((await firefox.tabs()).length).toBe(before);
  });

  it("opens one window for one action, as a user's click would", async () => {
    const { app, firefox, harness } = await onPage();
    const before = (await firefox.tabs()).length;

    const reply = await app.browser(`click ${button("Open several")}`);

    // The first it asks for, and it says so of the other.
    openedTab(reply.text, harness.siteUrl("qbf.test", "/referrer?several1"));
    expect(reply.text.match(/^popup blocked: .*$/gm)).toEqual([expect.stringContaining(harness.siteUrl("qbf.test", "/referrer?several2"))]);
    expect((await firefox.tabs()).length).toBe(before + 1);
  });
});
