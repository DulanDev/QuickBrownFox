import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const RESUME = "getByLabel('Resume')";
/** The visible label of a styled upload button, whose file input is hidden. */
const PHOTOS = "getByText('Photos')";

/** Content that must never show in the Audit log. */
const CONTENT = "Quick brown CV 1984";

/** A paired App on the upload fixture with Interact consent for qbf.test, and a folder of files it may be allowed. */
async function onPage(): Promise<{ app: App; firefox: Firefox; folder: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const folder = await harness.tempDir("qbf-uploads-");
  await writeFile(join(folder, "cv.txt"), CONTENT);
  await writeFile(join(folder, "a.txt"), "photo A");
  await writeFile(join(folder, "b.txt"), "photo B");
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/upload/page.html")}`);
  expect((await app.browser(`upload ${RESUME} ${join(folder, "cv.txt")}`)).text).toMatch(/no folder is allowed for upload/);
  await allowFolders(folder);
  expect((await app.browser(`upload ${RESUME} ${join(folder, "cv.txt")}`)).text).toMatch(/no Interact consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to interact with qbf\.test\. Allow Interact:/);
  await popup.click("Allow Interact always for qbf.test");
  await popup.waitForText(/Sites agents may act on\n+qbf\.test · always/i);
  return { app, firefox, folder };
}

/** Lists the folders upload may read in the harness's QuickBrownFox home, as the user would. */
const allowFolders = (...folders: string[]) => writeFile(join(harness!.home, "upload-folders.json"), JSON.stringify({ folders }));

/** The output of one step that should succeed, without its `✓` line. */
async function output(app: App, line: string): Promise<string> {
  const reply = await app.browser(line);
  expect(reply.isError, reply.text).toBe(false);
  return reply.text.split("\n").slice(1).join("\n");
}

describe("upload", () => {
  it("attaches files to file inputs, firing input and change, and the form sends their content", async () => {
    const { app, folder } = await onPage();

    expect(await output(app, `upload ${RESUME} ${join(folder, "cv.txt")}`)).toBe("attached cv.txt (19 bytes)");
    expect(await output(app, `upload ${PHOTOS} ${join(folder, "a.txt")} ${join(folder, "b.txt")}`)).toBe("attached a.txt (7 bytes), b.txt (7 bytes)");
    expect(await output(app, "get text #status")).toBe(
      "resume input: cv.txt 19 text/plain; resume change: cv.txt 19 text/plain; " +
        "photos input: a.txt 7 text/plain, b.txt 7 text/plain; photos change: a.txt 7 text/plain, b.txt 7 text/plain",
    );

    expect(await output(app, "click getByRole('button', {name: 'Send'})")).toBe(`navigated to ${harness!.siteUrl("qbf.test", "/upload-echo")}`);
    const sent = await output(app, "get text");
    expect(sent).toMatch(/name="resume"; filename="cv\.txt"\s+Content-Type: text\/plain\s+Quick brown CV 1984/);
    expect(sent).toMatch(/name="photos"; filename="a\.txt"\s+Content-Type: text\/plain\s+photo A/);
    expect(sent).toMatch(/name="photos"; filename="b\.txt"\s+Content-Type: text\/plain\s+photo B/);
  });

  it("refuses several files for a single input, and an element that is not a file input", async () => {
    const { app, folder } = await onPage();

    expect((await app.browser(`upload ${RESUME} ${join(folder, "a.txt")} ${join(folder, "b.txt")}`)).text).toMatch(/takes only one file/);
    expect((await app.browser(`upload getByLabel('Note') ${join(folder, "a.txt")}`)).text).toMatch(/is not a file input/);
    expect(await output(app, "get text #status")).toBe("Nothing yet");
  });

  it("refuses dotfiles, dot-folders, .. and symbolic links out of the allowed folder, user tabs, and logs names only", async () => {
    const { app, firefox, folder } = await onPage();
    const outside = await harness!.tempDir("qbf-outside-");
    await writeFile(join(outside, "secret.txt"), "top secret");
    await writeFile(join(folder, ".env"), "KEY=1");
    await mkdir(join(folder, ".ssh"));
    await writeFile(join(folder, ".ssh", "id"), "key");
    await symlink(join(outside, "secret.txt"), join(folder, "link.txt"));

    const refusals: [string, RegExp][] = [
      [join(folder, ".env"), /starts with a dot/],
      [join(folder, ".ssh", "id"), /starts with a dot/],
      [`${folder}/../${outside.split("/").at(-1)}/secret.txt`, /\.\./],
      [join(folder, "link.txt"), /symbolic link/],
    ];
    for (const [path, refusal] of refusals) {
      const reply = await app.browser(`upload ${RESUME} "${path}"`);
      expect(reply.isError, path).toBe(true);
      expect(reply.text, path).toMatch(refusal);
    }
    expect(await output(app, "get text #status")).toBe("Nothing yet");

    // A user tab is never acted on, even with Interact consent for its Site.
    await firefox.openTab(harness!.siteUrl("qbf.test", "/upload/page.html"));
    const list = await app.browser("tab list");
    const agentTab = /\* tab (\d+)/.exec(list.text)?.[1];
    const userTab = /tab (\d+) \(in front\): Upload/.exec(list.text)?.[1];
    expect(userTab, list.text).toBeDefined();
    const inUserTab = await app.browser(`tab select ${userTab}\nupload ${RESUME} ${join(folder, "cv.txt")}`);
    expect(inUserTab.text).toMatch(/this tab is not one of this Session's agent tabs, so QuickBrownFox will not act on it\./);

    // The Audit log names the files, never their content.
    expect((await app.browser(`tab select ${agentTab}\nupload ${RESUME} ${join(folder, "cv.txt")}`)).isError).toBe(false);
    const popup = await firefox.openPopup();
    const text = await popup.waitForText(/upload getByLabel\('Resume'\) cv\.txt · qbf\.test · ok/);
    expect(text).not.toContain(CONTENT);
  });
});
