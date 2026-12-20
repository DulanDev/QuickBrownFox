import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App in an agent tab on the requests fixture, without consent yet. */
async function onPage(path = "/requests/page.html"): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", path)}`);
  return { app, firefox, harness };
}

/** Have the user allow Read for qbf.test, which the App has asked for. */
async function allowRead(firefox: Firefox): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
}

/** The output of `requests` with these flags, once it matches `until`. */
async function requestsUntil(app: App, flags: string, until: RegExp): Promise<string> {
  let text = "";
  await expect
    .poll(async () => (text = (await app.browser(`requests ${flags}`)).text), { timeout: 15_000, interval: 250 })
    .toMatch(until);
  return text;
}

describe("requests", () => {
  it("captures only after the first ask, lists fetch and XHR calls, and redacts cookie and auth headers", async () => {
    const { app, firefox, harness } = await onPage();

    const denied = await app.browser("requests");
    expect(denied.isError).toBe(true);
    expect(denied.text).toMatch(/^✗ requests\nno Read consent for qbf\.test\./);
    await allowRead(firefox);

    const first = await app.browser("requests");
    expect(first).toEqual({
      text:
        "✓ requests\nCapture of this tab's requests started just now: requests made before it are not known. " +
        "Run `requests` again once the page has made some.",
      isError: false,
    });

    harness.signal("requests-go");
    const listed = await requestsUntil(app, "--url /requests/", /^\d+ GET 404 .*missing\.json$/m);
    expect(listed).toMatch(/^\d+ GET 200 fetch \d+ B http:\/\/qbf\.test:\d+\/requests\/data\.json\?late$/m);
    expect(listed).toMatch(/^\d+ GET 404 fetch \d+ B http:\/\/qbf\.test:\d+\/requests\/missing\.json$/m);
    // The page's own load, and its fetch as it loaded, came before capture started.
    expect(listed).not.toMatch(/early|page\.html/);

    const id = listed.match(/^(\d+) GET 200 fetch .*\?late$/m)![1];
    const detail = await app.browser(`requests ${id}`);
    expect(detail.isError).toBe(false);
    expect(detail.text).toMatch(new RegExp(`^✓ requests ${id}\\nrequest ${id}: GET http://qbf\\.test:\\d+/requests/data\\.json\\?late\\ntype: fetch\\nstatus: HTTP/1\\.1 200 OK`));
    expect(detail.text).toMatch(/^ {2}X-Test: visible$/m);
    expect(detail.text).toMatch(/^ {2}Authorization: \[redacted\]$/im);
    expect(detail.text).toMatch(/^ {2}Cookie: \[redacted\]$/im);
    expect(detail.text).toMatch(/response headers:\n(?: {2}.*\n)* {2}content-type: application\/json/i);
    expect(detail.text).not.toMatch(/s3cret/);

    const failed = await app.browser("requests --failed");
    expect(failed.text).toMatch(/^✓ requests --failed\n\d+ GET 404 fetch \d+ B http:\/\/qbf\.test:\d+\/requests\/missing\.json$/);
    const fetches = await app.browser("requests --type xhr --url requests/");
    expect(fetches.text.split("\n").slice(1)).toHaveLength(2);
    expect((await app.browser("requests --type script")).text).toBe("✓ requests --type script\nno matching requests");
    expect((await app.browser("requests 99999")).text).toMatch(/this page has no request 99999/);
  });

  it("shows a response body with --body, and the page still gets the same response", async () => {
    const { app, firefox, harness } = await onPage();
    await app.browser("requests");
    await allowRead(firefox);

    // The first ask starts capture: nothing made before it has a body.
    const before = await app.browser("requests 1 --body");
    expect(before.isError).toBe(true);
    expect(before.text).toMatch(/started just now, so it has no request 1 yet\. Bodies are kept only for requests made after capture started/);

    harness.signal("requests-body");
    await expect.poll(async () => (await app.browser("get text #state")).text, { timeout: 15_000, interval: 250 }).toMatch(/got /);
    // The page got every response whole, the long one past the cap too.
    expect((await app.browser("get text #state")).text).toBe('✓ get text #state\ngot {"items": [1, 2, 3]} and 100000 characters and 16 bytes');

    const listed = await requestsUntil(app, "", /^\d+ GET 200 .*blob\.bin$/m);
    // Reading a body keeps its size right: Firefox reports 0 for a response a filter reads.
    expect(listed).toMatch(/^\d+ GET 200 fetch 21 B http:\/\/qbf\.test:\d+\/requests\/data\.json\?body$/m);
    const idOf = (pattern: RegExp) => listed.match(new RegExp(`^(\\d+) \\w+ 200 fetch .*${pattern.source}$`, "m"))![1];

    const json = await app.browser(`requests ${idOf(/data\.json\?body/)} --body`);
    expect(json.isError).toBe(false);
    expect(json.text).toMatch(/\nbody \(application\/json, 21 B\):\n\{"items": \[1, 2, 3\]\}\n?$/);

    const long = await app.browser(`requests ${idOf(/upload-echo/)} --body`);
    expect(long.text).toMatch(/\nbody \(text\/plain, cut: only the first 20\.0 kB of 97\.7 kB were kept\):\n(?:0123456789)+/);
    expect(long.text).toMatch(/\n\[body cut at 20\.0 kB: QuickBrownFox keeps at most 20\.0 kB of a response body\]$/);
    expect(long.text.length).toBeLessThan(25_000);

    const binary = await app.browser(`requests ${idOf(/blob\.bin/)} --body`);
    expect(binary.text).toMatch(/\nbody: application\/octet-stream, 16 B, not text, so not shown$/);

    // Headers stay redacted with --body.
    const signal = await app.browser(`requests ${idOf(/data\.json\?body/)} --body`);
    expect(signal.text).toMatch(/^ {2}Cookie: \[redacted\]$/im);
    expect(signal.text).not.toMatch(/c00kie-s3cret/);
  });

  it("works on the user's own tab under Read consent, and writes each call to the Audit log", async () => {
    const { app, firefox, harness } = await onPage();
    await app.browser("requests");
    await allowRead(firefox);
    await firefox.openTab(harness.siteUrl("www.qbf.test", "/requests/page.html"));
    const tabs = (await app.browser("tab list")).text;
    const userTab = tabs.match(/^ {2}tab (\d+)(?: \(in front\))?: Requests/m)![1];

    await app.browser(`tab select ${userTab}`);
    expect((await app.browser("requests")).text).toMatch(/Capture of this tab's requests started just now/);
    expect(await requestsUntil(app, "--url signal", /^\d+ GET 200 fetch/m)).toMatch(/www\.qbf\.test:\d+\/signal\/requests-go/);

    const audit = await (await firefox.openPopup()).waitForText(/requests --url "signal"/);
    expect(audit).toMatch(/requests --url "signal" · qbf\.test · ok/);
    expect(audit).toMatch(/requests · qbf\.test · refused: no Read consent for qbf\.test\./);
  });

  it("keeps a busy page within the buffer and output caps", async () => {
    const { app, firefox, harness } = await onPage();
    await app.browser("requests");
    await allowRead(firefox);
    await app.browser("requests");

    harness.signal("requests-many");
    const listed = await requestsUntil(app, "--url many=", /older requests of this page were let go/);

    const lines = listed.split("\n");
    expect(lines[0]).toBe("✓ requests --url many=");
    expect(lines.filter((l) => /^\d+ GET /.test(l))).toHaveLength(100);
    expect(listed).toMatch(/\[\d+ matching requests: only the newest 100 shown\. Use --type, --failed, --method or --url to see fewer\]/);
    expect(listed).toMatch(/at most the newest 500 are kept\]$/);
    expect(listed.length).toBeLessThan(25_000);
  });

  it("shows a frame's requests only under its own Site's Read consent", async () => {
    const { app, firefox, harness } = await onPage("/requests/page.html?frame");
    await app.browser("requests");
    await allowRead(firefox);
    await app.browser("requests");

    harness.signal("requests-frame");
    const listed = await requestsUntil(app, "--url frame-data", /requests made in frames from other Sites not shown/);
    expect(listed).toMatch(/^✓ requests --url frame-data\nno matching requests\n\[\d+ requests made in frames from other Sites not shown/);

    // The user allows Read for the frame's Site too: its requests show.
    await app.browser("snapshot");
    const popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to read other\.test/);
    await popup.click("Allow Read for other.test");
    await popup.waitForText(/Sites agents may read\n+(?:.*\n)*other\.test/i);
    expect((await app.browser("requests --url frame-data")).text).toMatch(
      /^✓ requests --url frame-data\n\d+ GET 200 fetch \d+ B http:\/\/other\.test:\d+\/requests\/data\.json\?frame-data$/,
    );
  });
});
