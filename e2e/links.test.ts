import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App on a fixture page on qbf.test, with Read consent for qbf.test only. */
async function onPage(path: string): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", path)}`);
  // Asked for without consent, it fails like any other read, and the user sees the request.
  expect((await app.browser("get links")).text).toMatch(/^✗ get links\nno Read consent for qbf\.test\./);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  return { app, firefox, harness };
}

describe("get links", () => {
  it("lists a results page's links, so each result can be opened with goto", async () => {
    const { app, harness } = await onPage("/links/results.html");
    const job = (id: number) => harness.siteUrl("qbf.test", `/links/job.html?id=${id}`);

    const reply = await app.browser("get links #results");

    expect(reply).toEqual({
      isError: false,
      text: [
        "✓ get links #results",
        `Backend developer — ${job(101)}`,
        `Data engineer — ${job(102)}`,
        `Site reliability engineer — ${job(103)}`,
      ].join("\n"),
    });
    const second = reply.text.split("\n")[2]!.split(" — ")[1]!;
    expect((await app.browser(`goto ${second}\nget text h1`)).text).toMatch(/✓ get text h1\nJob 102$/);
  });

  it("lists the links the page shows, with their names and absolute URLs, and counts the others", async () => {
    const { app, harness } = await onPage("/links/page.html");
    const at = (path: string) => harness.siteUrl("qbf.test", path);

    expect(await app.browser("get links")).toEqual({
      isError: false,
      text: [
        "✓ get links",
        `Relative — ${at("/links/job.html?id=1")}`,
        "Protocol relative — http://other.test/protocol-relative",
        "Escaped — https://example.com/a%20b?q=%C3%A9",
        `Quotes — ${at("/links/job.html?id=5#it%27s%20%27quoted%27")}`,
        `Acme logo — ${at("/logo")}`,
        `Read the Acme ad — ${at("/labelled")}`,
        at("/nameless"),
        `Chart part — ${at("/chart")}`,
        `Data engineer — ${at("/component")}`,
        `Twice — ${at("/twice")}`,
        `Twice, another text — ${at("/twice")}`,
        `Twice — ${at("/twice")}`,
        `A route of a one-page app — ${at("/links/page.html#/jobs/7")}`,
        `Another route — ${at("/links/page.html#jobs/8")}`,
        `Berlin — ${at("/offices/berlin")}`,
        `Oslo — ${at("/offices/oslo")}`,
        `Plan of the office — ${at("/plan")}`,
        `Before the slot — ${at("/before")}`,
        `Slotted — ${at("/slotted")}`,
        `After the slot — ${at("/after")}`,
        "[7 links left out: a script, a jump within the page, not http(s), or a URL that is broken or over 10,000 characters]",
      ].join("\n"),
    });

    // One element's links only: a link itself, and an element without any.
    expect((await app.browser("get links getByRole('link', {name: 'Acme logo'})\nget links h1")).text).toBe(
      [
        "✓ get links getByRole('link', {name: 'Acme logo'})",
        `Acme logo — ${at("/logo")}`,
        "✓ get links h1",
        "(no links)",
      ].join("\n"),
    );

    // A quote in a URL is written so that goto takes it as it stands.
    const quotes = at("/links/job.html?id=5#it%27s%20%27quoted%27");
    expect(await app.browser(`goto ${quotes}\nget text h1`)).toEqual({ isError: false, text: `✓ goto ${quotes}\nJob\n${quotes}\n✓ get text h1\nJob 5` });
  });

  it("hides the secrets in URLs, and says how to open those links", async () => {
    const { app, harness } = await onPage("/links/secrets.html");
    const at = (path: string) => harness.siteUrl("qbf.test", path);

    const reply = await app.browser("get links");

    expect(reply.text).toBe(
      [
        "✓ get links",
        `Sign in — ${at("/signin?access_token=[redacted]&lang=en")}`,
        `http://qbf.test/reset?code=[redacted] in full — ${at("/reset?code=[redacted]")}`,
        `Ad — ${at("/ad?code_id=7&sort=date")}`,
        "[2 links with a secret in the URL, shown as [redacted]: goto can't open such a URL, but `click` can open the link, in an agent tab]",
      ].join("\n"),
    );
  });

  it("caps the list between two links, and says how many are left", async () => {
    const { app } = await onPage("/links/many.html");

    const reply = await app.browser("get links");

    const lines = reply.text.split("\n").slice(1);
    const links = lines.slice(0, -1);
    // Just under the cap: one more line would not have fit.
    const shown = links.join("\n").length;
    expect(shown).toBeLessThanOrEqual(20_000);
    expect(shown).toBeGreaterThan(19_950);
    for (const [i, line] of links.entries()) expect(line).toBe(`Ad ${i + 1} — https://example.com/ads/${i + 1}`);
    expect(lines.at(-1)).toBe(`[links cut at ${shown.toLocaleString("en-US")} characters: ${(2000 - links.length).toLocaleString("en-US")} more links not shown. Read on with \`get links --offset ${links.length}\`]`);
    expect(reply.text.length).toBeLessThan(21_000);

    // The command in the note goes on with the next link.
    const next = (await app.browser(`get links --offset ${links.length}`)).text.split("\n");
    expect(next[1]).toBe(`Ad ${links.length + 1} — https://example.com/ads/${links.length + 1}`);
    expect((await app.browser("get links --offset 5000")).text).toBe("✓ get links --offset 5000\n(nothing at offset 5000: there are 2,000 links)");
  });

  it("reads the same frames as get text: the page's own links, or those of the frame a target is in", async () => {
    const { app, harness } = await onPage("/links/framed.html");
    const at = (path: string) => harness.siteUrl("qbf.test", path);
    await app.waitForBrowser("snapshot", (r) => r.text.includes("Site reliability engineer"));

    expect((await app.browser("get links")).text).toBe(`✓ get links\nAbout — ${at("/about")}`);
    expect((await app.browser("get links getByRole('list', {name: 'Results'})")).text).toBe(
      [
        "✓ get links getByRole('list', {name: 'Results'})",
        `Backend developer — ${at("/links/job.html?id=101")}`,
        `Data engineer — ${at("/links/job.html?id=102")}`,
        `Site reliability engineer — ${at("/links/job.html?id=103")}`,
      ].join("\n"),
    );
    // The frame from other.test has no consent of its own: nothing in it is read.
    expect((await app.browser("get links #plain")).text).toMatch(/^✗ get links #plain\nnothing matches #plain\./);
  });

  it("reads a user tab under Read consent alone, and the audit log has each read", async () => {
    const { app, firefox, harness } = await onPage("/links/job.html");
    const results = harness.siteUrl("qbf.test", "/links/results.html");
    await firefox.openTab(results);
    const list = await app.waitForBrowser("tab list", (r) => r.text.includes(results));
    const id = list.text.split("\n").find((line) => line.includes(results))!.match(/\d+/)![0];

    const reply = await app.browser(`tab select ${id}\nget links #results`);

    expect(reply.isError).toBe(false);
    expect(reply.text).toContain(`Data engineer — ${harness.siteUrl("qbf.test", "/links/job.html?id=102")}`);
    const popup = await (await firefox.openPopup()).waitForText(/get links #results/);
    expect(popup).toMatch(/\nget links #results · qbf\.test · ok\n/);
    expect(popup).toMatch(/\nget links · qbf\.test · refused: no Read consent for qbf\.test\./);
    expect(popup).not.toContain("job.html?id=102");
  });

  it("resolves links against the page's <base>", async () => {
    const { app, harness } = await onPage("/links/base.html");

    expect((await app.browser("get links")).text).toBe(
      [
        "✓ get links",
        `Relative to the base — ${harness.siteUrl("qbf.test", "/jobs/berlin/42")}`,
        `A part of the base's page — ${harness.siteUrl("qbf.test", "/jobs/berlin/#apply")}`,
      ].join("\n"),
    );
  });
});
