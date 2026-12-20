/**
 * The read path on saved copies of real pages (ticket 18): a GitHub
 * repository page, the Hacker News front page, a site built of web
 * components (Shoelace's docs) and one whose live examples are cross-Site
 * iframes inside shadow roots (MDN). Each fixture's header says where it
 * came from and how it was saved. They are served by the fixture server, and
 * hold no external resources, so these tests never touch the network.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const REAL = join(import.meta.dirname, "fixtures/real");

/** A paired App with Read any site on, so frames from other Sites are read too, on one saved page. */
async function onRealPage(path: string): Promise<App> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const popup = await firefox.openPopup();
  await popup.click("Read any site until Firefox closes");
  await popup.waitForText(/Read any site\n+On/i);
  await app.browser(`goto ${harness.siteUrl("qbf.test", `/real/${path}`)}`);
  return app;
}

/** A Snapshot's whole length: what it shows, and what the cap left out. */
function fullLength(text: string): number {
  const cut = /\n\[snapshot cut at ([\d,]+) characters: ([\d,]+) more not shown\. Use -i or --depth to see less\]$/.exec(text);
  if (cut === null) return text.length;
  return Number(cut[1]!.replaceAll(",", "")) + Number(cut[2]!.replaceAll(",", ""));
}

/** The Ref on the first line that starts (after its indent) with `line`. */
function refOf(snapshot: string, line: string): string {
  const escaped = line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^ *${escaped}(?: \\[[^\\]]+\\])* \\[ref=(f?\\d*e\\d+)\\]`, "m").exec(snapshot);
  if (match === null) throw new Error(`no line ${line} in:\n${snapshot}`);
  return match[1]!;
}

describe("saved real pages", () => {
  it("hold no external resources, so they never reach the network", async () => {
    const files: string[] = [];
    for (const entry of await readdir(REAL, { recursive: true })) if (entry.endsWith(".html")) files.push(entry);
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const file of files) {
      const html = await readFile(join(REAL, file), "utf8");
      // Each fixture names its source in its header.
      expect(html, file).toMatch(/^<!DOCTYPE html>\n<!--\n {2}Saved from /);
      expect(html, file).not.toMatch(/<link\b|<base\b|<img[^>]*\ssrcset=|\s(src|srcset|poster|data|action)="(https?:)?\/\//i);
      expect(html, file).not.toMatch(/url\(\s*['"]?(https?:)?\/\//i);
      // The only script is the tests' own, which points saved frames at the fixture server.
      expect(html.match(/<script\b/g)?.length ?? 0, file).toBeLessThanOrEqual(1);
    }
  });
});

describe("a GitHub repository page", () => {
  it("gives a compact Snapshot, a much smaller one with -i, and Refs, locators and find that resolve", async () => {
    const app = await onRealPage("github.html");

    const full = await app.browser("snapshot");
    expect(full.isError).toBe(false);
    expect(full.text).toContain('- heading "Folders and files" [level=2]');
    // A table cell is no longer named after all it holds.
    expect(full.text).not.toMatch(/- (row|cell) "[^"]*\(Directory\)/);
    expect(fullLength(full.text)).toBeLessThan(24_000);

    const interactive = await app.browser("snapshot -i");
    expect(interactive.isError).toBe(false);
    expect(fullLength(interactive.text)).toBeLessThan(9_000);
    expect(fullLength(interactive.text)).toBeLessThan(fullLength(full.text) * 0.4);
    expect(interactive.text).not.toMatch(/- (paragraph|heading|text|row|cell)\b/);

    const readme = refOf(interactive.text, '- link "README.md, (File)"');
    const signIn = refOf(interactive.text, '- link "Sign in"');
    expect(await app.browser(`get text ${readme}\nget text ${signIn}`)).toEqual({
      isError: false,
      text: `✓ get text ${readme}\nREADME.md\n✓ get text ${signIn}\nSign in`,
    });

    expect(await app.browser("get text getByRole('link', { name: 'README.md, (File)' })\nget count getByRole('button', { name: 'Code', exact: true })")).toEqual(
      {
        isError: false,
        text: "✓ get text getByRole('link', { name: 'README.md, (File)' })\nREADME.md\n✓ get count getByRole('button', { name: 'Code', exact: true })\n1",
      },
    );

    // Zoomed into the file table's body, every file's row is there.
    const body = await app.browser(`snapshot "table[aria-labelledby='folders-and-files'] tbody"`);
    expect(body.isError).toBe(false);
    expect(body.text).toMatch(/^✓ snapshot .*\n- rowgroup:\n {2}- row:/);
    expect(body.text).toContain('- link "README.md, (File)"');
    expect(body.text).toContain('- link "vitest.config.ts, (File)"');

    const find = await app.browser('find "Folders and files"');
    expect(find.isError).toBe(false);
    expect(find.text).toMatch(/^✓ find "Folders and files"\n- heading "Folders and files" \[level=2\] \[ref=e\d+\]\n/);
    expect(find.text).toMatch(/- table "Folders and files" \[ref=e\d+\]/);
  });
});

describe("the Hacker News front page", () => {
  it("fits whole in one Snapshot, with -i half its size, and its Refs, locators and find resolve", async () => {
    const app = await onRealPage("hn.html");

    const full = await app.browser("snapshot");
    expect(full.isError).toBe(false);
    // The page is laid out in tables: a row is not named after the whole page it holds.
    expect(full.text).not.toContain("[snapshot cut at");
    expect(full.text).not.toMatch(/- (row|cell) "[^"]{120}/);
    expect(full.text.length).toBeLessThan(18_000);
    // The upvote link is named by the tooltip inside it.
    expect(full.text.match(/- link "upvote" \[ref=e\d+\]/g)).toHaveLength(30);

    const interactive = await app.browser("snapshot -i");
    expect(interactive.isError).toBe(false);
    expect(interactive.text.length).toBeLessThan(9_000);
    expect(interactive.text.length).toBeLessThan(full.text.length * 0.5);
    expect(interactive.text).not.toMatch(/- (row|cell|table)\b/);

    const login = refOf(interactive.text, '- link "login"');
    // The first story's title link comes after its upvote link.
    const story = /- link "upvote" \[ref=e\d+\]\n *- link "([^"]+)" \[ref=(e\d+)\]/.exec(interactive.text);
    expect(story, interactive.text).not.toBeNull();
    const [, title, first] = story!;
    expect(await app.browser(`get text ${login}\nget text ${first}`)).toEqual({
      isError: false,
      text: `✓ get text ${login}\nlogin\n✓ get text ${first}\n${title}`,
    });

    expect(
      await app.browser("get count getByRole('link', { name: 'upvote' })\nget text getByRole('link', { name: 'More', exact: true })"),
    ).toEqual({
      isError: false,
      text: "✓ get count getByRole('link', { name: 'upvote' })\n30\n✓ get text getByRole('link', { name: 'More', exact: true })\nMore",
    });

    const find = await app.browser(`find ${JSON.stringify(title)}`);
    expect(find.isError).toBe(false);
    expect(find.text.split("\n")).toContain(`- link ${JSON.stringify(title)} [ref=${first}]`);
  });
});

describe("a site built of web components (Shoelace)", () => {
  it("shows fields inside shadow roots, named by their shadow labels or placeholders, with Refs that resolve", async () => {
    const app = await onRealPage("shoelace.html");

    const interactive = await app.browser("snapshot -i");
    expect(interactive.isError).toBe(false);
    expect(interactive.text).not.toContain("[snapshot cut at");
    // Each <sl-input> renders a native input in its shadow root, labelled there.
    const name = refOf(interactive.text, '- textbox "What is your name?"');
    const nickname = refOf(interactive.text, '- textbox "Nickname"');
    // A field with only a placeholder is named by it.
    expect(interactive.text).toMatch(/- textbox "Type something" \[ref=e\d+\]/);
    expect(interactive.text).toMatch(/- textbox "Disabled" \[disabled\] \[ref=e\d+\]/);

    const full = await app.browser("snapshot");
    expect(full.text).toContain(`- textbox "What is your name?" [ref=${name}]`);
    expect(fullLength(interactive.text)).toBeLessThan(fullLength(full.text) * 0.4);

    expect(await app.browser(`get value ${name}\nget count getByLabel('Nickname')\nget count getByPlaceholder('Type something')`)).toEqual({
      isError: false,
      text: [`✓ get value ${name}`, "(empty)", "✓ get count getByLabel('Nickname')", "1", "✓ get count getByPlaceholder('Type something')", "2"].join("\n"),
    });
    expect((await app.browser(`get text ${nickname}`)).isError).toBe(false);

    const find = await app.browser('find "would you like people to call you"');
    expect(find.isError).toBe(false);
    // Narrowed to the help text in the shadow root, not the field's whole form control.
    expect(find.text).toMatch(/^✓ find "would you like people to call you"\n- generic \[ref=e\d+\]: What would you like people to call you\?$/);
  });
});

describe("a page with cross-Site iframes in shadow roots (MDN)", () => {
  it("shows each frame's content under its iframe line, nested frames too, with Refs that resolve", async () => {
    const app = await onRealPage("mdn/iframe.html");

    const interactive = await app.browser("snapshot -i");
    expect(interactive.isError).toBe(false);
    // The live examples' frames sit in shadow roots; the map is a frame inside the first.
    const map = /- iframe "Output":\n( +)- iframe "Inline Frame Example":\n\1 {2}- button "Zoom In" \[ref=(f\d+e1)\]/.exec(interactive.text);
    const example = /- iframe "Output":\n( +)- iframe "iframe Example 1":\n\1 {2}- link "Learn more" \[ref=(f\d+e1)\]/.exec(interactive.text);
    expect(map, interactive.text).not.toBeNull();
    expect(example, interactive.text).not.toBeNull();
    const zoomIn = map![2]!;
    const learnMore = example![2]!;
    const reset = refOf(interactive.text, '- button "Reset"');

    const full = await app.browser("snapshot");
    expect(fullLength(interactive.text)).toBeLessThan(fullLength(full.text) * 0.4);

    expect(await app.browser(`get text ${learnMore}\nget text ${reset}\nget count getByRole('button', { name: 'Zoom In' })`)).toEqual({
      isError: false,
      text: [`✓ get text ${learnMore}`, "Learn more", `✓ get text ${reset}`, "Reset", "✓ get count getByRole('button', { name: 'Zoom In' })", "1"].join(
        "\n",
      ),
    });
    expect((await app.browser(`get text ${zoomIn}`)).isError).toBe(false);

    const find = await app.browser('find "Learn more"');
    expect(find.isError).toBe(false);
    expect(find.text).toContain(`- link "Learn more" [ref=${learnMore}]`);
  });
});

describe("get markdown on saved real pages", () => {
  it("reads MDN's and Wikipedia's articles with their structure and without the site's own menus, and Hacker News whole", async () => {
    const app = await onRealPage("mdn/iframe.html");
    /** The whole page's Markdown, every part read. */
    const read = async (): Promise<string> => {
      let whole = "";
      for (let next: string | undefined = "get markdown"; next !== undefined; ) {
        const reply = await app.browser(next);
        expect(reply.isError).toBe(false);
        const note = /\n\[markdown cut at .*Read on with `(.*)`\]$/.exec(reply.text);
        whole += reply.text.slice(`✓ ${next}\n`.length, note?.index);
        next = note?.[1];
        expect(whole.length).toBeLessThan(100_000);
      }
      return whole;
    };

    const mdn = await read();
    expect(mdn).toMatch(/^\[only the page's main part was read: .*\]\n# `<iframe>` HTML inline frame element\n/);
    expect(mdn).toContain("\n- `allow`\n\n  Specifies a [Permissions Policy](");
    expect(mdn).toContain('\n\n```html\n<iframe\n  src="https://example.org"\n  title="iframe Example 1"\n');
    expect(mdn).toContain("\n## Technical summary\n\n|  |  |\n| --- | --- |\n");
    expect(mdn).toContain("\n| Permitted content | None. |\n");
    expect(mdn).toContain('\n[iframe "Output"]\n');
    expect(mdn).not.toContain("Skip to main content");

    await app.browser(`goto ${harness!.siteUrl("qbf.test", "/snapshot/wikipedia.html")}`);
    const wikipedia = await read();
    expect(wikipedia).toMatch(/^\[only the page's main part was read: .*\]\n# The quick brown fox jumps over the lazy dog\n/);
    expect(wikipedia).toContain('is an [English](https://en.wikipedia.org/wiki/English_language)-language [pangram](https://en.wikipedia.org/wiki/Pangram); it');
    expect(wikipedia).toMatch(/\n## History\n/);
    expect(wikipedia).toMatch(/\n\| Components \| - \[Keyboard layout\]\(/);
    expect(wikipedia).not.toContain("Jump to content");

    // Laid out in tables, with no main part marked: a story is a line, not a table's row.
    await app.browser(`goto ${harness!.siteUrl("qbf.test", "/real/hn.html")}`);
    const hn = await read();
    expect(hn).toMatch(/^\[this page marks no main part that has content: the whole page was read\]\n/);
    expect(hn).toMatch(/\n1\\\. \[upvote\]\(.*\) \[Ask HN: What are you optimistic about\?\]\(.*\)\n\n189 points by /);
    expect(hn).not.toContain("| --- |");
  });
});
