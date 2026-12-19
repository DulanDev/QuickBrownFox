import { afterEach, describe, expect, it } from "vitest";
import { pairingCode, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** Type the Pairing code and press Pair, leaving Firefox's prompt to share data unanswered. */
async function typeCode(app: App, firefox: Firefox): Promise<void> {
  const code = await pairingCode(app);
  const popup = await firefox.openPopup();
  expect(await popup.text()).toMatch(/Firefox then asks if QuickBrownFox may collect browsing activity and website content/);
  await popup.fill("Pairing code", code);
  await popup.click("Pair");
}

describe("data consent", () => {
  it("is asked by Firefox when the user pairs, and agent calls work once it is given", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");

    await typeCode(app, firefox);
    expect(await firefox.answerDataPrompt(true)).toMatch(/browsing activity, website content/);

    const popup = await firefox.openPopup();
    const text = await popup.waitForText(/Paired\. AI apps/);
    expect(text).not.toMatch(/Allow sharing/);
    expect((await app.browser(`goto ${harness.fixtureUrl()}`)).isError).toBe(false);
  });

  it("refuses every agent call while the user has not given it, and the popup can ask again", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    await typeCode(app, firefox);
    await firefox.answerDataPrompt(false);

    // Pairing itself is done.
    expect((await app.waitForBrowser("status", (r) => !r.isError)).text).toMatch(/extension connected/);
    for (const command of [`goto ${harness.fixtureUrl()}`, "tab list"]) {
      const reply = await app.browser(command);
      expect(reply.isError).toBe(true);
      expect(reply.text).toMatch(/has not yet let QuickBrownFox share browsing activity and website content/);
      expect(reply.text).toMatch(/press Allow sharing/);
    }
    expect((await firefox.tabs()).some((t) => t.group !== undefined)).toBe(false);

    const popup = await firefox.openPopup();
    await popup.waitForText(/Paired, but AI apps can't use this Firefox profile until you allow sharing/);
    await popup.click("Allow sharing");
    await firefox.answerDataPrompt(true);

    await app.waitForBrowser("tab list", (r) => !r.isError);
  });
});
