import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const COUNT = "getByRole('button', {name: 'Count'})";

const NO_INTERACT =
  "no Interact consent for qbf.test. Ask the user to allow it: they click the QuickBrownFox button " +
  "in the Firefox toolbar and choose Allow Interact for qbf.test. Then try again.";

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A paired App, with its agent tab on the click fixture on qbf.test. */
async function onPage(): Promise<{ app: App; firefox: Firefox; harness: Harness; url: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = harness.siteUrl("qbf.test", "/click/page.html");
  await app.browser(`goto ${url}`);
  return { app, firefox, harness, url };
}

/**
 * Click once to raise an Interact request for `site`, and have the user allow
 * it in the popup, for this session or always.
 */
async function allowInteract(app: App, firefox: Firefox, site: string, duration: "always" | "this session", asker = "Test App") {
  const reply = await app.browser(`click ${COUNT}`);
  expect(reply.text).toMatch(new RegExp(`no Interact consent for ${escape(site)}`));
  const popup = await firefox.openPopup();
  await popup.waitForText(new RegExp(`${escape(asker)} asks to interact with ${escape(site)}\\. Allow Interact:`));
  await popup.click(`Allow Interact ${duration} for ${site}`);
  await popup.waitForText(new RegExp(`Sites agents may act on\\n+${escape(site)} · ${duration === "always" ? "always" : "this session"}`, "i"));
}

/** The status line the fixture writes each click into. */
async function status(app: App): Promise<string> {
  const reply = await app.browser("get text #status");
  expect(reply.isError).toBe(false);
  return reply.text.replace(/^✓ get text #status\n/, "");
}

/** The Ref the Snapshot gives the line that matches `line`. */
function refOf(snapshot: string, line: RegExp): string {
  const found = snapshot.split("\n").find((l) => line.test(l));
  const ref = found && /\[ref=(\w+)\]/.exec(found)?.[1];
  if (!ref) throw new Error(`no Ref for ${line} in:\n${snapshot}`);
  return ref;
}

describe("click", () => {
  it("fails at once without Interact consent, telling the agent to ask the user, and raises a request", async () => {
    const { app, firefox } = await onPage();
    expect(await firefox.badgeText()).toBe("");

    const started = Date.now();
    const reply = await app.browser(`click ${COUNT}`);

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(reply).toEqual({ text: `✗ click ${COUNT}\n${NO_INTERACT}`, isError: true });
    await expect.poll(() => firefox.badgeText()).toBe("1");
    const popup = await firefox.openPopup();
    const text = await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
    expect(text).toMatch(/This session/);
    expect(text).toMatch(/Always/);
    expect(text).toMatch(/Deny/);
    // Read consent alone does not let the agent click.
    await app.browser("get text");
    await popup.waitForText(/Test App asks to read qbf\.test/);
    await popup.click("Allow Read for qbf.test");
    await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
    expect((await app.browser(`click ${COUNT}`)).text).toBe(`✗ click ${COUNT}\n${NO_INTERACT}`);
    expect(await status(app)).toBe("Nothing clicked");
  });

  it("clicks a Ref with Interact consent: scrolled into view, the full pointer and mouse sequence, the handler runs", async () => {
    const { app, firefox } = await onPage();
    await allowInteract(app, firefox, "qbf.test", "always");
    await expect.poll(() => firefox.badgeText()).toBe("");

    // Interact consent implies Read consent: the Snapshot needs no other grant.
    const snapshot = await app.browser("snapshot");
    expect(snapshot.isError).toBe(false);
    const ref = refOf(snapshot.text, /button "Count"/);

    const reply = await app.browser(`click ${ref}`);

    expect(reply).toEqual({ text: `✓ click ${ref}`, isError: false });
    expect(await status(app)).toBe(
      "Count clicked 1 time(s) in view, focused: true, at the centre: true. Events: " +
        "pointerover pointerenter mouseover mouseenter pointermove mousemove pointerdown mousedown pointerup mouseup click",
    );
  });

  it("never clicks in a user tab, even on a Site with Interact consent", async () => {
    const { app, firefox, url } = await onPage();
    await allowInteract(app, firefox, "qbf.test", "always");
    await firefox.openTab(url);
    const list = await app.browser("tab list");
    const userTab = /tab (\d+) \(in front\): Clicks/.exec(list.text)?.[1];
    expect(userTab, list.text).toBeDefined();

    const reply = await app.browser(`tab select ${userTab}\nclick ${COUNT}`);

    expect(reply.isError, reply.text).toBe(true);
    expect(reply.text).toMatch(
      new RegExp(
        `✗ step 2 of 2 failed: click ${escape(COUNT)}\\nthis tab is not one of this Session's agent tabs, so QuickBrownFox will not act on it\\.`,
      ),
    );
    expect(await status(app)).toBe("Nothing clicked");
  });

  it("lets a This session grant cover only the Session that asked, and Always every Session", async () => {
    const { app, firefox, harness, url } = await onPage();
    await allowInteract(app, firefox, "qbf.test", "this session");
    expect((await app.browser(`click ${COUNT}`)).isError).toBe(false);

    const second = await harness.connectApp("Second App");
    await second.browser(`goto ${url}`);
    expect((await second.browser(`click ${COUNT}`)).text).toBe(`✗ click ${COUNT}\n${NO_INTERACT}`);

    await allowInteract(second, firefox, "qbf.test", "always", "Second App");
    expect((await second.browser(`click ${COUNT}`)).text).toBe(`✓ click ${COUNT}`);
    expect((await app.browser(`click ${COUNT}`)).text).toBe(`✓ click ${COUNT}`);
  });

  it("ends a This session grant when its Session ends", async () => {
    const { app, firefox, harness, url } = await onPage();
    await allowInteract(app, firefox, "qbf.test", "this session");
    const popup = await firefox.openPopup();
    expect(await popup.text()).toMatch(/Sites agents may act on\n+qbf\.test · this session of Test App \(s-[0-9a-f]{6}\)/i);

    await app.close();

    await (await firefox.openPopup()).waitForText(/Sites agents may act on\n+None\./i);
    const next = await harness.connectApp("Test App");
    expect((await next.browser(`goto ${url}\nclick ${COUNT}`)).text).toMatch(new RegExp(`✗ step 2 of 2 failed: click ${escape(COUNT)}\\n${escape(NO_INTERACT)}$`));
  });

  it("lists Interact grants in the popup, and fails again after the user revokes one", async () => {
    const { app, firefox } = await onPage();
    await allowInteract(app, firefox, "qbf.test", "always");
    expect((await app.browser(`click ${COUNT}`)).isError).toBe(false);

    const popup = await firefox.openPopup();
    await popup.click("Revoke Interact for qbf.test");
    await popup.waitForText(/Sites agents may act on\n+None\./i);

    expect((await app.browser(`click ${COUNT}`)).text).toBe(`✗ click ${COUNT}\n${NO_INTERACT}`);

    // A This session grant is revoked on its own row.
    await allowInteract(app, firefox, "qbf.test", "this session");
    const listed = await (await firefox.openPopup()).text();
    const session = /qbf\.test · this session of Test App \((s-[0-9a-f]{6})\)/.exec(listed)?.[1];
    expect(session, listed).toBeDefined();
    const again = await firefox.openPopup();
    await again.click(`Revoke Interact for qbf.test, session ${session}`);
    await again.waitForText(/Sites agents may act on\n+None\./i);
    expect((await app.browser(`click ${COUNT}`)).text).toBe(`✗ click ${COUNT}\n${NO_INTERACT}`);
  });

  it("clicks a locator, a Ref in a same-Site frame and a Ref in a closed shadow root", async () => {
    const { app, firefox } = await onPage();
    await allowInteract(app, firefox, "qbf.test", "always");

    expect((await app.browser(`click ${COUNT}`)).text).toBe(`✓ click ${COUNT}`);
    expect(await status(app)).toMatch(/^Count clicked 1 time\(s\) in view/);

    const snapshot = (await app.browser("snapshot")).text;
    const shadow = refOf(snapshot, /button "Shadow action"/);
    const frame = refOf(snapshot, /button "Frame button"/);
    expect(frame).toMatch(/^f\d+e\d+$/);

    expect((await app.browser(`click ${shadow}`)).text).toBe(`✓ click ${shadow}`);
    expect(await status(app)).toBe("Shadow action clicked");
    expect((await app.browser(`click ${frame}`)).text).toBe(`✓ click ${frame}`);
    await expect.poll(() => status(app)).toBe("Frame button clicked on qbf.test");
  });

  it("needs a frame's own Site's Interact consent to click in a frame from another Site", async () => {
    const { app, firefox } = await onPage();
    await allowInteract(app, firefox, "qbf.test", "always");
    // Reading the other Site's frame needs its own Read consent first.
    await app.browser("snapshot");
    let popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to read other\.test/);
    await popup.click("Allow Read for other.test");
    await popup.waitForText(/Sites agents may read\n+other\.test/i);
    const snapshot = (await app.browser("snapshot")).text;
    const other = refOf(snapshot.slice(snapshot.indexOf('iframe "Other site"')), /button "Frame button"/);

    const refused = await app.browser(`click ${other}`);
    expect(refused.text).toBe(
      `✗ click ${other}\nno Interact consent for other.test, which a frame on this page shows. Ask the user to allow it: ` +
        "they click the QuickBrownFox button in the Firefox toolbar and choose Allow Interact for other.test. Then try again.",
    );
    popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to interact with other\.test/);
    await popup.click("Allow Interact always for other.test");
    await popup.waitForText(/other\.test · always/);

    expect((await app.browser(`click ${other}`)).text).toBe(`✓ click ${other}`);
    await expect.poll(() => status(app)).toBe("Frame button clicked on other.test");
  });

  it("refuses a click while the user has pressed Stop, and clicks again after Resume", async () => {
    const { app, firefox } = await onPage();
    await allowInteract(app, firefox, "qbf.test", "always");
    const popup = await firefox.openPopup();
    await popup.click("Stop all agents");
    await popup.waitForText(/Stopped/);

    const reply = await app.browser(`click ${COUNT}`);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^✗ click getByRole\('button', \{name: 'Count'\}\)\nStopped by the user/);

    const again = await firefox.openPopup();
    await again.click("Resume");
    await again.waitForText(/Stop all agents/);
    // The stopped click never reached the page.
    expect(await status(app)).toBe("Nothing clicked");
    expect((await app.browser(`click ${COUNT}`)).text).toBe(`✓ click ${COUNT}`);
  });

  it("records each click in the Audit log with its Session and target", async () => {
    const { app, firefox } = await onPage();
    await allowInteract(app, firefox, "qbf.test", "always");
    await app.browser(`click ${COUNT}`);

    const text = await (await firefox.openPopup()).waitForText(new RegExp(`click ${escape(COUNT)} · qbf\\.test · ok`));
    expect(text).toMatch(
      new RegExp(
        `\\d{1,2}:\\d{2}:\\d{2} · Test App · Session s-[0-9a-f]{6}\\nclick ${escape(COUNT)} · qbf\\.test · ok\\n` +
          `[^\\n]*\\nclick ${escape(COUNT)} · qbf\\.test · refused: no Interact consent for qbf\\.test\\.`,
      ),
    );
  });

  it("help click documents the command", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");

    const reply = await app.browser("help click");

    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/^✓ help click\nUsage: click <target>\n\nClick an element/);
    expect(reply.text).toMatch(/agent tabs/);
    expect(reply.text).toMatch(/Interact consent/);
    expect(reply.text).toMatch(/this session or always/);
    expect(reply.text).toMatch(/help targets/);
    expect((await app.browser("help")).text).toMatch(/\n {2}click +Click an element/);
  });
});
