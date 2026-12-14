import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const REPORT = "name,total\nJane,12\nSam,7\n";
const MONTHLY = "getByRole('link', {name: 'Monthly report'})";

/** A paired App, with its agent tab on the download fixture on qbf.test. */
async function onPage(): Promise<{ app: App; firefox: Firefox; harness: Harness }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/download/page.html")}`);
  return { app, firefox, harness };
}

/** Download once to raise an Interact request for qbf.test, and have the user allow it always in the popup. */
async function allowInteract(app: App, firefox: Firefox): Promise<void> {
  const reply = await app.browser(`download ${MONTHLY}`);
  expect(reply.text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
}

/** The path a successful download step reports, checked to be in the harness's downloads folder. */
async function savedPath(text: string, firefox: Firefox): Promise<string> {
  const path = /^saved (.+): [\d,]+ bytes?/m.exec(text)?.[1];
  if (path === undefined) throw new Error(`no saved path in:\n${text}`);
  expect(await realpath(dirname(path))).toBe(await realpath(firefox.downloadDir));
  return path;
}

describe("download", () => {
  it("clicks a link that starts a download, and reports the file's path, size and type", async () => {
    const { app, firefox, harness } = await onPage();
    await allowInteract(app, firefox);

    const reply = await app.browser(`download ${MONTHLY}`);
    expect(reply.isError).toBe(false);
    const url = harness.siteUrl("qbf.test", "/download/report.csv");
    expect(reply.text).toMatch(new RegExp(`^✓ download ${MONTHLY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\nsaved .+/report\\.csv: ${Buffer.byteLength(REPORT)} bytes, application/octet-stream, from ${url.replace(/[.?]/g, "\\$&")}$`));
    expect(await readFile(await savedPath(reply.text, firefox), "utf8")).toBe(REPORT);
  });

  it("downloads a URL the same way, and records it in the audit log with its URL and path", async () => {
    const { app, firefox, harness } = await onPage();
    await allowInteract(app, firefox);
    const url = harness.siteUrl("qbf.test", "/download/report.csv");

    const reply = await app.browser(`download ${url}`);
    expect(reply.isError, reply.text).toBe(false);
    const path = await savedPath(reply.text, firefox);
    expect(await readFile(path, "utf8")).toBe(REPORT);

    const popup = await firefox.openPopup();
    await popup.waitForText(new RegExp(`download ${url.replace(/[.?]/g, "\\$&")} → ${path.replace(/[.?()]/g, "\\$&")} · qbf\\.test · ok`));
  });

  it("never replaces a file of the same name: Firefox saves the new one under a new name", async () => {
    const { app, firefox, harness } = await onPage();
    await allowInteract(app, firefox);
    const mine = join(firefox.downloadDir, "report.csv");
    await writeFile(mine, "the user's own file\n");

    const byUrl = await app.browser(`download ${harness.siteUrl("qbf.test", "/download/report.csv")}`);
    const byClick = await app.browser(`download ${MONTHLY}`);

    const paths = [await savedPath(byUrl.text, firefox), await savedPath(byClick.text, firefox)];
    expect(new Set(paths.map((p) => p.split("/").pop())).size).toBe(2);
    for (const path of paths) {
      expect(path.endsWith("/report.csv")).toBe(false);
      expect(await readFile(path, "utf8")).toBe(REPORT);
    }
    expect(await readFile(mine, "utf8")).toBe("the user's own file\n");
  });

  it("fails with TIMEOUT when a click starts no download, or a download does not finish in time", async () => {
    const { app, firefox, harness } = await onPage();
    await allowInteract(app, firefox);

    const nothing = await app.browser("download getByRole('button', {name: 'Nothing'}) --timeout 1000");
    expect(nothing.isError).toBe(true);
    expect(nothing.text).toMatch(/started no download within 1 s/);

    const hanging = await app.browser(`download ${harness.siteUrl("qbf.test", "/hang")} --timeout 1000`);
    expect(hanging.isError).toBe(true);
    expect(hanging.text).toMatch(/had not finished in time .*so it was cancelled\. Try again with a longer --timeout/);
  });

  it("says why a download failed", async () => {
    const { app, firefox, harness } = await onPage();
    await allowInteract(app, firefox);
    const url = harness.siteUrl("qbf.test", "/download/missing.csv");

    const reply = await app.browser(`download ${url}`);
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain(`the download of ${url} failed: the server has no such file (SERVER_BAD_CONTENT).`);
  });

  it("needs Interact consent for a URL's own Site, not the page's", async () => {
    const { app, firefox, harness } = await onPage();
    await allowInteract(app, firefox);

    const reply = await app.browser(`download ${harness.siteUrl("other.test", "/download/report.csv")}`);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/no Interact consent for other\.test/);
  });

  it("downloads only from an agent tab", async () => {
    const { app, firefox, harness } = await onPage();
    await allowInteract(app, firefox);
    const userPage = harness.siteUrl("www.qbf.test", "/download/page.html");
    await firefox.openTab(userPage);
    const list = await app.browser("tab list");
    const userTab = new RegExp(`tab (\\d+) \\(in front\\): Downloads — ${userPage.replace(/[.?]/g, "\\$&")}`).exec(list.text)?.[1];
    expect(userTab, list.text).toBeDefined();

    const reply = await app.browser(`tab select ${userTab}\ndownload ${harness.siteUrl("qbf.test", "/download/report.csv")}`);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/not one of this Session's agent tabs/);
  });
});
