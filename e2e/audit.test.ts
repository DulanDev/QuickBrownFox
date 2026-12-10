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
          entry("get url and title", "qbf.test", "ok"),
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
});
