/**
 * What an agent gets of another add-on's elements in a page, such as a
 * password manager's menu beside a login form (ticket 61). The other add-on is
 * our own, in `e2e/add-ons/password-menu`: the page's query says how it builds
 * its menu.
 */
import { afterEach, describe, expect, it } from "vitest";
import { allowInteract } from "./eval-tasks.ts";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";
import { imageOf } from "./png.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const SIGN_IN = "getByRole('button', {name: 'Sign in'})";
const ACCOUNT = "vault-user@example.com";
const ACCOUNT_BUTTON = `getByRole('button', {name: 'Fill ${ACCOUNT}'})`;
/** The account's button, as a Snapshot or `find` shows it. */
const ACCOUNT_LINE = /^- button "Fill vault-user@example\.com" \[ref=e\d+\]$/m;

type Menu = "closed" | "open" | "plain" | "frame";

/** The colour at a point of the menu with nothing else on it, in a screenshot of the view. */
async function menuColor(app: App): Promise<string> {
  return imageOf(await app.browser("screenshot")).colorAt(300, 300);
}

/** A paired App with this consent for qbf.test, next to the password menu add-on. */
async function besidePasswordMenu(consent: "Read" | "Interact" = "Interact"): Promise<{
  app: App;
  firefox: Firefox;
  /** The login page, with this kind of menu on it. */
  loginUrl(menu: Menu): string;
  /** Open the login page in the agent tab, and wait for the add-on's menu. */
  openLogin(menu: Menu): Promise<void>;
}> {
  harness = await startHarness();
  const { siteUrl } = harness;
  const firefox = await harness.launchFirefox();
  await firefox.installAddOn("password-menu");
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${siteUrl("qbf.test", "/add-ons/login.html")}`);
  if (consent === "Interact") {
    await allowInteract(app, firefox, "qbf.test", `click ${SIGN_IN}`);
  } else {
    expect((await app.browser("snapshot")).text).toMatch(/no Read consent for qbf\.test/);
    const popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to read qbf\.test/);
    await popup.click("Allow Read for qbf.test");
    await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  }
  const loginUrl = (menu: Menu) => siteUrl("qbf.test", `/add-ons/login.html?menu=${menu}`);
  return {
    app,
    firefox,
    loginUrl,
    async openLogin(menu) {
      await app.browser(`goto ${loginUrl(menu)}`);
      // The add-on adds its menu once the page is parsed.
      await app.waitForBrowser("get count '#vault-menu'", (reply) => reply.text.endsWith("\n1"));
    },
  };
}

describe("another add-on's menu in the page", () => {
  it("shows as a frame alone, when it is a frame of the add-on's own page", async () => {
    const { app, openLogin } = await besidePasswordMenu();
    await openLogin("frame");
    // The frame has loaded the add-on's page, which a screenshot shows.
    await expect.poll(() => menuColor(app), { timeout: 10_000 }).toBe("#00aaff");

    const snapshot = await app.browser("snapshot");
    expect(snapshot.isError).toBe(false);
    expect(snapshot.text).toContain('- button "Sign in"');
    expect(snapshot.text).toMatch(/^- iframe "Vault"$/m);
    const reads = await app.browser(`get text\nfind ${ACCOUNT}\nget count getByText('${ACCOUNT}')`);
    expect(reads.text).toMatch(/nothing found\n✓ get count .*\n0$/);
    for (const reply of [snapshot, reads]) expect(reply.text).not.toMatch(/Saved for this site|- button "Fill/);

    const click = await app.browser(`click ${ACCOUNT_BUTTON}`);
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

  // Decided in ADR 0010: nothing is held back, as Firefox doesn't say which elements another add-on made.
  it("reads and clicks as the page's own, in a closed or open shadow root or as plain elements", async () => {
    const { app, openLogin } = await besidePasswordMenu();
    for (const menu of ["closed", "open", "plain"] as const) {
      await openLogin(menu);
      const snapshot = await app.browser("snapshot");
      expect(snapshot.text, menu).toContain("- paragraph: Saved for this site");
      expect(snapshot.text, menu).toMatch(ACCOUNT_LINE);
      expect((await app.browser(`find ${ACCOUNT}`)).text, menu).toMatch(ACCOUNT_LINE);
      expect((await app.browser("get text")).text, menu).toContain(`Fill ${ACCOUNT}`);
      expect((await app.browser(`get count getByText('${ACCOUNT}')`)).text, menu).toMatch(/\n1$/);

      expect(await menuColor(app), menu).toBe("#ffffdd");

      // The page's own closed shadow root is read beside it.
      expect(snapshot.text, menu).toContain('- button "Forgot password"');

      const click = await app.browser(`click ${ACCOUNT_BUTTON}\nget value #user`);
      expect(click, menu).toEqual({ isError: false, text: `✓ click ${ACCOUNT_BUTTON}\n✓ get value #user\n${ACCOUNT}` });
    }
  });

  it("is read with Read consent alone, but clicked only with Interact consent", async () => {
    const { app, openLogin } = await besidePasswordMenu("Read");
    await openLogin("closed");
    expect((await app.browser("snapshot")).text).toMatch(ACCOUNT_LINE);

    const click = await app.browser(`click ${ACCOUNT_BUTTON}`);
    expect(click.isError).toBe(true);
    expect(click.text).toContain("no Interact consent for qbf.test");
    expect((await app.browser("get value #user")).text).toBe("✓ get value #user\n(empty)");
  });

  it("is read in the user's own tab too, but never clicked there", async () => {
    const { app, firefox, loginUrl } = await besidePasswordMenu();
    await firefox.openTab(loginUrl("closed"));
    const list = await app.browser("tab list");
    const id = /^[* ]*tab (\S+) \(in front\): Login/m.exec(list.text)?.[1];
    expect(id, list.text).toBeDefined();

    await app.browser(`tab select ${id}`);
    const snapshot = await app.waitForBrowser("snapshot", (reply) => ACCOUNT_LINE.test(reply.text));
    expect(snapshot.isError).toBe(false);

    const click = await app.browser(`click ${ACCOUNT_BUTTON}`);
    expect(click.isError).toBe(true);
    expect(click.text).toContain("this tab is not one of this Session's agent tabs");
    expect((await app.browser("get value #user")).text).toBe("✓ get value #user\n(empty)");
  });
});
