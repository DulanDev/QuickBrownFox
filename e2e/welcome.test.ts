import { afterEach, describe, expect, it } from "vitest";
import { pairingCode, pairThroughPopup, startHarness, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const welcomeTabs = async (firefox: Firefox) => (await firefox.tabs()).filter((tab) => tab.url.endsWith("/welcome.html"));

describe("the welcome page", () => {
  it("opens after a first install, not after an update, and follows the user from waiting to paired", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    // What web-ext installs is a temporary add-on.
    await firefox.openPopup();
    expect(await welcomeTabs(firefox)).toEqual([]);

    await firefox.reinstallExtension({ fromStore: true });
    const page = await firefox.welcomePage();
    await page.waitForText(/^Waiting for your AI app\./m);

    const app = await harness.connectApp("Test App");
    await pairingCode(app);
    await page.waitForText(/^Connected, but not paired yet\./m);

    await pairThroughPopup(app, firefox);
    await page.waitForText(/^Paired\. AI apps on this computer can use this Firefox profile\./m);

    const popup = await firefox.openPopup();
    await popup.click("Stop all agents");
    await page.waitForText(/^Stopped\. /m);
    await popup.click("Resume");
    await page.waitForText(/^Paired\. AI apps/m);

    await firefox.updateExtension();
    // The update closed the old page. The new version is up once its popup opens.
    await firefox.openPopup();
    expect(await welcomeTabs(firefox)).toEqual([]);
  });

  it("copies each App's command or JSON as it is", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    await firefox.reinstallExtension({ fromStore: true });
    const page = await firefox.welcomePage();

    await page.click("Copy the setup command");
    await page.waitForText(/^Copied$/m);
    expect(await firefox.copiedText()).toBe("npx @dulanh/quickbrownfox setup");

    await page.click("Claude Desktop");
    await page.click("Copy for Claude Desktop");
    await expect
      .poll(async () => JSON.parse(await firefox.copiedText().then((text) => (text.startsWith("{") ? text : "{}"))))
      .toEqual({ mcpServers: { quickbrownfox: { command: "npx", args: ["-y", "@dulanh/quickbrownfox"] } } });

    // From tab to tab with the arrow keys, as in any tab list, then on to the Copy button.
    await page.click("Claude Desktop");
    expect(await page.press("ArrowLeft")).toBe("Claude Code");
    expect(await page.press("ArrowLeft")).toBe("GitHub Copilot in VS Code");
    expect(await page.press("Home")).toBe("Claude Code");
    expect(await page.press("Tab")).toBe("Copy for Claude Code");
    await page.press("Enter");
    await expect.poll(() => firefox.copiedText()).toBe("claude mcp add --scope user quickbrownfox -- npx -y @dulanh/quickbrownfox");
  });

  it("is linked from the popup while nothing is connected", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const popup = await firefox.openPopup();
    await popup.click("How to set up");
    await (await firefox.welcomePage()).waitForText(/^Waiting for your AI app\./m);

    await pairingCode(await harness.connectApp("Test App"));
    expect(await (await firefox.openPopup()).waitForText(/Connected to the QuickBrownFox Daemon/)).not.toMatch(/How to set up/);
  });

  it("can neither pair nor change consent, and no agent can read it", async () => {
    harness = await startHarness();
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    const code = await pairingCode(app);
    await firefox.reinstallExtension({ fromStore: true });
    const page = await firefox.welcomePage();
    await page.waitForText(/^Connected, but not paired yet\./m);

    // Every message the popup can send, the ones that only ask included.
    for (const message of [
      { type: "pair", code },
      { type: "unpair" },
      { type: "status" },
      { type: "consent" },
      { type: "audit" },
      { type: "data-consent" },
      { type: "stop-state" },
      { type: "eval-state" },
      { type: "set-port", port: "9999" },
      { type: "reset-port" },
      { type: "allow-read", site: "qbf.test" },
      { type: "allow-interact", site: "qbf.test", duration: "always" },
      { type: "allow-interact", site: "qbf.test", duration: "session", shown: ["s-000000"] },
      { type: "deny", site: "qbf.test" },
      { type: "revoke", site: "qbf.test" },
      { type: "block", input: "qbf.test" },
      { type: "unblock", site: "qbf.test" },
      { type: "read-any-site", mode: "always" },
      { type: "set-waits", on: false },
      { type: "set-eval", on: true },
      { type: "stop" },
      { type: "resume" },
      { type: "leftovers" },
      { type: "close-leftovers", shown: [1] },
    ]) {
      expect(await page.send(message), message.type).toBeNull();
    }
    expect((await app.browser("status")).text).toMatch(/not paired/i);

    await pairThroughPopup(app, firefox);
    const popup = await firefox.openPopup();
    const text = await popup.text();
    expect(text).not.toMatch(/qbf\.test/);
    expect(text).toMatch(/Until Firefox closes/);
    expect(text).toMatch(new RegExp(`port ${harness.extensionPort}\\.`));

    // Even under Read any site, the page is out of an agent's reach.
    await popup.click("Read any site always");
    await expect.poll(async () => (await app.browser(`goto ${harness!.fixtureUrl()}`)).isError).toBe(false);
    const { url } = (await welcomeTabs(firefox))[0]!;
    expect((await app.browser("tab list")).text).not.toMatch(/welcome|Set up QuickBrownFox/i);
    expect((await app.browser(`goto ${url}`)).text).toMatch(/never opens extension pages/);
  });
});
