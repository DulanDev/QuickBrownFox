import { afterEach, describe, expect, it } from "vitest";
import { isProcessAlive, pairThroughPopup, startHarness, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe("several Apps at once", () => {
  it("gives each App's Session its own agent tab group, labelled with the App's name", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const code = await harness.connectApp("Claude Code");
    const desktop = await harness.connectApp("Claude Desktop");
    await pairThroughPopup(code, firefox);
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");

    // Both forwarders talk to the one Daemon at the same time.
    const [codeReply, desktopReply] = await Promise.all([code.browser(`goto ${a}`), desktop.browser(`goto ${b}`)]);

    expect(codeReply).toEqual({ text: `✓ goto ${a}\nPage A\n${a}`, isError: false });
    expect(desktopReply).toEqual({ text: `✓ goto ${b}\nPage B\n${b}`, isError: false });
    const tabs = await firefox.tabs();
    expect(tabs.filter((t) => t.group === "QBF - Claude Code").map((t) => t.url)).toEqual([a]);
    expect(tabs.filter((t) => t.group === "QBF - Claude Desktop").map((t) => t.url)).toEqual([b]);
  });

  it("numbers the group of a second Session of the same App", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const first = await harness.connectApp("Claude Code");
    const second = await harness.connectApp("Claude Code");
    await pairThroughPopup(first, firefox);
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");

    await first.browser(`goto ${a}`);
    await second.browser(`goto ${b}`);

    const tabs = await firefox.tabs();
    expect(tabs.filter((t) => t.group === "QBF - Claude Code").map((t) => t.url)).toEqual([a]);
    expect(tabs.filter((t) => t.group === "QBF - Claude Code (2)").map((t) => t.url)).toEqual([b]);
  });

  it("gives two Sessions of the same App different groups when both start at once", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const first = await harness.connectApp("Claude Code");
    const second = await harness.connectApp("Claude Code");
    await pairThroughPopup(first, firefox);
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");

    await Promise.all([first.browser(`goto ${a}`), second.browser(`goto ${b}`)]);

    const groups = (await firefox.tabs()).filter((t) => t.group?.startsWith("QBF - Claude Code"));
    expect(groups.map((t) => t.group).sort()).toEqual(["QBF - Claude Code", "QBF - Claude Code (2)"]);
    expect(groups.map((t) => t.url).sort()).toEqual([a, b].sort());
  });

  it("adopts the group a closed Session of the same App left open", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const first = await harness.connectApp("Claude Code");
    await pairThroughPopup(first, firefox);
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");
    await first.browser(`goto ${a}`);
    await first.close();

    const next = await harness.connectApp("Claude Code");
    await next.browser(`goto ${b}`);

    const tabs = await firefox.tabs();
    expect(tabs.filter((t) => t.group === "QBF - Claude Code").map((t) => t.url).sort()).toEqual([a, b].sort());
    expect(tabs.some((t) => t.group === "QBF - Claude Code (2)")).toBe(false);
    // The left-over tab is now the new Session's agent tab.
    expect((await next.browser("tab list")).text).toMatch(new RegExp(`tab \\d+ \\(agent\\): Page A`));
  });

  it("never adopts another App's group", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const desktop = await harness.connectApp("Claude Desktop");
    await pairThroughPopup(desktop, firefox);
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");
    await desktop.browser(`goto ${a}`);
    await desktop.close();

    const code = await harness.connectApp("Claude Code");
    await code.browser(`goto ${b}`);

    const tabs = await firefox.tabs();
    expect(tabs.filter((t) => t.group === "QBF - Claude Desktop").map((t) => t.url)).toEqual([a]);
    expect(tabs.filter((t) => t.group === "QBF - Claude Code").map((t) => t.url)).toEqual([b]);
  });

  it("adopts the App's group after the Daemon restarts", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Claude Code");
    await pairThroughPopup(app, firefox);
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");
    await app.browser(`goto ${a}`);
    const { pid } = await harness.daemonInfo();

    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid)).toBe(false);
    // The App's next call starts a new Daemon, and with it a new Session.
    await app.waitForBrowser("status", (r) => /extension connected/i.test(r.text));
    await app.browser(`goto ${b}`);

    const tabs = await firefox.tabs();
    expect(tabs.filter((t) => t.group === "QBF - Claude Code").map((t) => t.url).sort()).toEqual([a, b].sort());
    expect(tabs.some((t) => t.group === "QBF - Claude Code (2)")).toBe(false);
  });

  it("keeps each Session's current tab its own while both work in parallel", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const code = await harness.connectApp("Claude Code");
    const desktop = await harness.connectApp("Claude Desktop");
    await pairThroughPopup(code, firefox);
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");
    const slow = harness.fixtureUrl("/nav/slow.html");

    // Interleave each Session's navigations with the other's reads.
    const [codeReply, desktopReply] = await Promise.all([
      code.browser(`goto ${a}\ngoto ${slow}\nback\nget url\nget title`),
      desktop.browser(`goto ${b}\nget url\ngoto ${a}\nreload\nget url`),
    ]);

    expect(codeReply.isError).toBe(false);
    expect(codeReply.text.split("\n").slice(-4)).toEqual(["✓ get url", a, "✓ get title", "Page A"]);
    expect(desktopReply.isError).toBe(false);
    expect(desktopReply.text.split("\n").slice(-2)).toEqual(["✓ get url", a]);

    // A later goto by one Session moves only its own tab.
    await desktop.browser(`goto ${b}`);
    expect((await code.browser("get url")).text).toBe(`✓ get url\n${a}`);
    expect((await desktop.browser("get url")).text).toBe(`✓ get url\n${b}`);
    const tabs = await firefox.tabs();
    expect(tabs.filter((t) => t.group === "QBF - Claude Code").map((t) => t.url)).toEqual([a]);
    expect(tabs.filter((t) => t.group === "QBF - Claude Desktop").map((t) => t.url)).toEqual([b]);
  });

  it("gives a Session that joins later its own numbered group", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const first = await harness.connectApp("Claude Code");
    await pairThroughPopup(first, firefox);
    const a = harness.fixtureUrl("/nav/a.html");
    const b = harness.fixtureUrl("/nav/b.html");
    await first.browser(`goto ${a}`);

    const second = await harness.connectApp("Claude Code");
    await second.browser(`goto ${b}`);
    // The second Session's commands act on its own tab, not the first one's.
    await second.browser("reload");

    expect((await first.browser("get url")).text).toBe(`✓ get url\n${a}`);
    expect((await second.browser("get url")).text).toBe(`✓ get url\n${b}`);
    const tabs = await firefox.tabs();
    expect(tabs.filter((t) => t.group === "QBF - Claude Code (2)").map((t) => t.url)).toEqual([b]);
  });
});
