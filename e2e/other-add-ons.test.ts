/**
 * What an agent gets of another add-on's elements in a page, such as a
 * password manager's menu beside a login form (ticket 61). The other add-on is
 * our own, in `e2e/add-ons/password-menu`: the page's query says how it builds
 * its menu.
 */
import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const SIGN_IN = "getByRole('button', {name: 'Sign in'})";
const ACCOUNT = "vault-user@example.com";

/** A paired App with Interact consent for qbf.test, next to the password menu add-on, and a way to open the login page with a kind of menu. */
async function besidePasswordMenu(): Promise<{ app: App; openLogin(menu: "closed" | "open" | "plain" | "frame"): Promise<void> }> {
  harness = await startHarness();
  const { siteUrl } = harness;
  const firefox = await harness.launchFirefox();
  await firefox.installAddOn("password-menu");
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${siteUrl("qbf.test", "/add-ons/login.html")}`);
  await app.browser(`click ${SIGN_IN}`);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to interact with qbf\.test/);
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test/i);
  return {
    app,
    async openLogin(menu) {
      await app.browser(`goto ${siteUrl("qbf.test", `/add-ons/login.html?menu=${menu}`)}`);
      // The add-on adds its menu once the page is parsed.
      await app.waitForBrowser("get count '#vault-menu'", (reply) => reply.text.endsWith("\n1"));
    },
  };
}

describe("another add-on's menu in the page", () => {
  it("shows as a frame alone, when it is a frame of the add-on's own page", async () => {
    const { app, openLogin } = await besidePasswordMenu();
    await openLogin("frame");

    const snapshot = await app.browser("snapshot");
    expect(snapshot.isError).toBe(false);
    expect(snapshot.text).toContain('- button "Sign in"');
    expect(snapshot.text).toMatch(/^- iframe "Vault"$/m);
    const reads = await app.browser(`get text\nfind ${ACCOUNT}\nget count getByText('${ACCOUNT}')`);
    expect(reads.text).toMatch(/nothing found\n✓ get count .*\n0$/);
    for (const reply of [snapshot, reads]) expect(reply.text).not.toMatch(/Saved for this site|- button "Fill/);

    const click = await app.browser(`click getByRole('button', {name: 'Fill ${ACCOUNT}'})`);
    expect(click.isError).toBe(true);
    expect(click.text).toContain("nothing matches");
  });

  it("still covers what is under it, without the error giving away what a shadow root or frame holds", async () => {
    const { app, openLogin } = await besidePasswordMenu();
    for (const menu of ["closed", "open", "frame"] as const) {
      await openLogin(menu);
      const click = await app.browser(`click ${SIGN_IN}`);
      expect(click.isError, menu).toBe(true);
      expect(click.text, menu).toContain("is covered by div#vault-menu, which would get the pointer instead");
      expect(click.text, menu).not.toMatch(/Saved for this site|vault-user/);
    }
  });

  // A limit, not a goal: Firefox keeps no record of which script made an element or an open root.
  it("reads as the page's own, when it is plain elements or an open shadow root", async () => {
    const { app, openLogin } = await besidePasswordMenu();
    for (const menu of ["plain", "open"] as const) {
      await openLogin(menu);
      const snapshot = await app.browser("snapshot");
      expect(snapshot.text, menu).toContain("- paragraph: Saved for this site");
      expect(snapshot.text, menu).toContain(`- button "Fill ${ACCOUNT}"`);
    }
  });
});
