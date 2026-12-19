import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** The popup's Audit log section, from its heading to the end. */
function auditSection(popupText: string): string {
  const start = popupText.search(/^Audit log$/im);
  expect(start, `the popup has no Audit log section:\n${popupText}`).toBeGreaterThanOrEqual(0);
  return popupText.slice(start);
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("Audit log", () => {
  it("lists each command with its App, Session, Site and result, newest first, refusals included", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await pairThroughPopup(app, firefox);
    const url = harness.siteUrl("www.qbf.test", "/text/article.html");

    await app.browser(`goto ${url}\nget title`);
    await app.browser("get text");
    await app.browser("goto about:config");

    const popup = await firefox.openPopup();
    const text = auditSection(await popup.waitForText(/goto about:config/));
    const entry = (command: string, site: string, result: string) =>
      `\\d{1,2}:\\d{2}:\\d{2} · Test App · Session s-[0-9a-f]{6}\\n${escape(command)} · ${escape(site)} · ${escape(result)}`;
    expect(text).toMatch(
      new RegExp(
        [
          entry("goto about:config", "no Site", "refused: QuickBrownFox never opens about: pages."),
          entry("get text", "qbf.test", "refused: no Read consent for qbf.test.") + "[^\\n]*",
          entry("get title", "qbf.test", "ok"),
          entry(`goto ${url}`, "qbf.test", "ok"),
        ].join("\\n"),
      ),
    );
  });

  it("names each Session, so two Apps' calls can be told apart", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const first = await harness.connectApp("First App");
    await pairThroughPopup(first, firefox);
    const second = await harness.connectApp("Second App");

    await first.browser(`goto ${harness.siteUrl("qbf.test", "/text/article.html")}`);
    await second.browser(`goto ${harness.siteUrl("other.test", "/text/article.html")}`);

    const text = auditSection(await (await firefox.openPopup()).waitForText(/Second App/));
    const [, secondSession] = text.match(/Second App · Session (s-[0-9a-f]{6})\ngoto http:\/\/other\.test/) ?? [];
    const [, firstSession] = text.match(/First App · Session (s-[0-9a-f]{6})\ngoto http:\/\/qbf\.test/) ?? [];
    expect(firstSession).toBeDefined();
    expect(secondSession).toBeDefined();
    expect(firstSession).not.toBe(secondSession);
  });

  it("lists calls in a private window until Firefox restarts, and keeps those in normal windows", async () => {
    harness = await startHarness();
    const profileDir = await harness.tempDir("qbf-profile-");
    const firefox = await harness.launchFirefox({ profileDir });
    await firefox.allowInPrivateWindows();
    const open = await harness.connectApp("Open App");
    await pairThroughPopup(open, firefox);
    const page = (name: string) => harness!.siteUrl("qbf.test", `/text/article.html?${name}`);
    // A host that never resolves, so its page fails to load at once.
    const broken = (name: string) => `http://no-such-host.invalid/${name}`;

    await open.browser(`goto ${page("normal")}`);
    await firefox.openWindow("private");
    // A Session's first agent tab opens in the window in front.
    const hidden = await harness.connectApp("Private App");
    expect((await hidden.browser(`goto ${page("secret")}\nget title`)).isError).toBe(false);
    const failing = await harness.connectApp("Failing App");
    expect((await failing.browser(`goto ${broken("secret-first")}`)).isError).toBe(true);
    expect((await open.browser("get url")).isError).toBe(false);
    expect((await open.browser(`goto ${broken("normal-broken")}`)).isError).toBe(true);
    await firefox.openWindow("normal");
    expect((await hidden.browser(`goto ${broken("secret-broken")}`)).isError).toBe(true);

    const inPrivate = (await firefox.tabs()).filter((t) => t.private && t.group !== undefined);
    expect(inPrivate.map((t) => t.group)).toEqual(["QBF - Private App", "QBF - Failing App"]);
    const normal = [page("normal"), "get url", broken("normal-broken")];
    const secret = [page("secret"), "get title", broken("secret-broken"), broken("secret-first")];
    const before = auditSection(await (await firefox.openPopup()).waitForText(/secret-broken/));
    for (const command of [...normal, ...secret]) expect(before).toContain(command);

    await firefox.exit();
    const restarted = await harness.launchFirefox({ profileDir });
    const after = auditSection(await (await restarted.openPopup()).waitForText(/normal-broken/));
    for (const command of normal) expect(after).toContain(command);
    for (const command of ["secret", "get title", "Private App", "Failing App"]) expect(after).not.toContain(command);
  });
});
