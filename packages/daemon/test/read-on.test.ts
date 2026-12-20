import { describeLink, ExtensionMethods, type Link, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { linksPart } from "../../extension/src/links.ts";
import { markdownPart } from "../../extension/src/markdown.ts";
import { optionsPart, textPart } from "../../extension/src/parts.ts";
import { BROWSER_TOOL, callTool, MAX_OUTPUT_CHARS, type EngineOptions } from "../src/engine.ts";
import { Session } from "../src/session.ts";

type Params = { offset?: number };

/** A Session on tab 7, with an extension that answers with `answers`; every call's params are recorded. */
function fixture(answers: Record<string, (params: Params) => unknown>) {
  const calls: Record<string, unknown>[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      calls.push(params);
      return answers[method]!(params);
    },
  } as unknown as RpcPeer;
  const session = new Session("Test App");
  session.currentTab = 7;
  const browser = async (commands: string, options?: EngineOptions) => {
    const reply = await callTool({ extension: () => extension, extensionPort: 1234, session }, BROWSER_TOOL.name, { commands }, options);
    return { text: reply.content[0].text, isError: reply.isError === true };
  };
  return { calls, browser };
}

/** A page with this text, read as the extension reads it, `max` characters at a time. */
const page = (text: string, max = 20_000) =>
  fixture({
    [ExtensionMethods.text]: ({ offset = 0 }) => textPart(text, offset, max),
    [ExtensionMethods.value]: ({ offset = 0 }) => ({ kind: "text", ...textPart(text, offset, max) }),
  });

/** A page with these links. */
const linksPage = (links: Link[], max = 20_000) =>
  fixture({
    [ExtensionMethods.links]: ({ offset = 0 }) => linksPart({ links, leftOut: 0 }, offset, max),
  });

/** A page with this Markdown, which marks no main part. */
const markdownPage = (markdown: string, max = 20_000, about: object = { read: "page", mainParts: 0 }) =>
  fixture({
    [ExtensionMethods.markdown]: ({ offset = 0 }) => ({ ...markdownPart(markdown, offset, max), ...about }),
  });

const READ_WHOLE = "[this page marks no main part that has content: the whole page was read]";

/** The command a cut output's note gives, or undefined if it has none. */
const nextCommand = (text: string) => /\. Read on (?:from there )?with `(.*)`\]$/m.exec(text.split("\n").findLast((l) => l.startsWith("[")) ?? "")?.[1];

describe("reading on from a cut", () => {
  it("the note under a cut text is the next command, and the last part has none", async () => {
    const { calls, browser } = page("abcdefghij", 4);

    expect((await browser("get text")).text).toBe(
      "✓ get text\nabcd\n[text cut at 4 characters: 6 more not shown. Read on with `get text --offset 4`]",
    );
    expect((await browser("get text --offset 4")).text).toBe(
      "✓ get text --offset 4\nefgh\n[text cut at 4 characters: 2 more not shown. Read on with `get text --offset 8`]",
    );
    expect((await browser("get text --offset 8")).text).toBe("✓ get text --offset 8\nij");
    expect(calls.map((c) => c.offset)).toEqual([undefined, 4, 8]);
  });

  it("keeps the target in the command, quoted as it must be typed", async () => {
    const { browser } = page("abcdefghij", 4);

    expect(nextCommand((await browser("get text e12")).text)).toBe("get text e12 --offset 4");
    expect(nextCommand((await browser("get value e12 --offset 2")).text)).toBe("get value e12 --offset 6");
    expect(nextCommand((await browser("get text getByRole('main', {name: 'Job ad'})")).text)).toBe(
      "get text getByRole('main', {name: 'Job ad'}) --offset 4",
    );
    expect(nextCommand((await browser(`get text 'main > [title="Job ad"]'`)).text)).toBe(
      'get text "main > [title=\\"Job ad\\"]" --offset 4',
    );
  });

  it("gives the next link's number under cut links", async () => {
    const ads = [1, 2, 3].map((i) => ({ text: `Ad ${i}`, url: `https://a.test/${i}` }));
    const { calls, browser } = linksPage(ads, 50);

    expect((await browser("get links #ads")).text).toBe(
      "✓ get links #ads\nAd 1 — https://a.test/1\nAd 2 — https://a.test/2\n" +
        "[links cut at 47 characters: 1 more link not shown. Read on with `get links #ads --offset 2`]",
    );
    expect((await browser("get links #ads --offset 2")).text).toBe("✓ get links #ads --offset 2\nAd 3 — https://a.test/3");
    expect(calls.at(-1)).toMatchObject({ offset: 2 });
  });

  it("counts a select's chosen options", async () => {
    const { browser } = fixture({
      [ExtensionMethods.value]: ({ offset = 0 }) => ({ kind: "options", ...optionsPart(["Red", "Green", "Blue"], offset, 9) }),
    });

    expect((await browser("get value e8")).text).toBe(
      "✓ get value e8\nRed\nGreen\n[1 more chosen option not shown. Read on with `get value e8 --offset 2`]",
    );
    expect((await browser("get value e8 --offset 2")).text).toBe("✓ get value e8 --offset 2\nBlue");
    expect((await browser("get value e8 --offset 3")).text).toBe("✓ get value e8 --offset 3\n(nothing at offset 3: 3 options are chosen)");
  });

  it("an offset past the end says how long the whole is", async () => {
    const text = page("x".repeat(1234)).browser;
    const links = linksPage([{ text: "Ad", url: "https://a.test/" }]).browser;

    expect(await text("get text --offset 1234")).toEqual({
      isError: false,
      text: "✓ get text --offset 1234\n(nothing at offset 1234: the text is 1,234 characters long)",
    });
    expect((await text("get value e3 --offset 90000")).text).toMatch(/\n\(nothing at offset 90000: the value is 1,234 characters long\)$/);
    expect((await links("get links --offset 5")).text).toMatch(/\n\(nothing at offset 5: there is 1 link\)$/);
    expect((await page("").browser("get value e3 --offset 5")).text).toMatch(/\n\(nothing at offset 5: the value is 0 characters long\)$/);
  });
});

describe("lines of our own above a part", () => {
  const ROWS = Array.from({ length: 300 }, (_, i) => `| Job ${i} | Berlin |`).join("\n");
  const PAGE = `# Jobs\n\n| Job | City |\n| --- | --- |\n${ROWS}`;
  const INSIDE = "[this part starts inside a table: its header is repeated here]\n| Job | City |\n| --- | --- |";

  it("get markdown says first that the page was read whole, and on reading on what the part starts inside of", async () => {
    const { browser } = markdownPage(PAGE, 80);

    const first = (await browser("get markdown")).text;
    expect(first).toBe(
      `✓ get markdown\n${READ_WHOLE}\n${PAGE.slice(0, 74)}\n` +
        `[markdown cut at 74 characters: ${(PAGE.length - 74).toLocaleString("en-US")} more not shown. Read on with \`get markdown --offset 74\`]`,
    );
    const second = (await browser(nextCommand(first)!)).text;
    expect(second.startsWith(`✓ get markdown --offset 74\n${INSIDE}\n${PAGE.slice(74, 120)}`)).toBe(true);
  });

  it.each([
    [{ read: "main" }, "[only the page's main part was read: `get text` reads the whole page]\nText"],
    [{ read: "page", mainParts: 1200 }, "[this page marks 1,200 main parts: the whole page was read]\nText"],
    [{ read: "target" }, "Text"],
  ])("says what was read: %j", async (about, output) => {
    expect((await markdownPage("Text", 100, about).browser("get markdown")).text).toBe(`✓ get markdown\n${output}`);
  });

  it("says when there is nothing to read", async () => {
    expect((await markdownPage("").browser("get markdown")).text).toBe(`✓ get markdown\n${READ_WHOLE}\n(no content)`);
    expect((await markdownPage("", 9, { read: "target" }).browser("get markdown #a")).text).toBe("✓ get markdown #a\n(no content)");
    expect((await markdownPage("Text").browser("get markdown --offset 4")).text).toBe(
      "✓ get markdown --offset 4\n(nothing at offset 4: the markdown is 4 characters long)",
    );
  });

  it("don't count for the offset that the cap on the whole call gives", async () => {
    const { browser } = markdownPage(PAGE);

    for (const offset of [0, 2000]) {
      for (const maxOutputChars of [200, 250, 300, 301, 302, 303, 310, 1000]) {
        const { text } = await browser(`get markdown --offset ${offset}`, { maxOutputChars });

        expect(text.length).toBeLessThanOrEqual(maxOutputChars);
        const [, head, ...lines] = text.split("\n");
        const shown = lines.slice(offset === 0 ? 0 : 2, -1).join("\n");
        const next = Number(nextCommand(text)!.split(" ").at(-1));
        if (head !== (offset === 0 ? READ_WHOLE : INSIDE.split("\n")[0])) expect(next).toBe(offset);
        else expect(PAGE.slice(offset, next)).toBe(shown);
      }
    }
  });
});

describe("an extension from before --offset", () => {
  const old = fixture({
    [ExtensionMethods.text]: () => ({ text: "the start", cut: 100 }),
    [ExtensionMethods.links]: () => ({ links: [{ text: "Ad", url: "https://a.test/" }], total: 9, leftOut: 0 }),
    [ExtensionMethods.value]: () => ({ kind: "options", selected: ["Red"], cut: 2 }),
  }).browser;

  it.each(["get text --offset 9", "get links --offset 1", "get value e3 --offset 1"])("%s fails rather than give the start again", async (line) => {
    const reply = await old(line);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^✗ .*\nthe QuickBrownFox add-on in Firefox is too old for --offset.*update/);
    expect(reply.text).not.toMatch(/the start|Ad|Red/);
  });

  it("still gives the start, without a command that would fail", async () => {
    expect((await old("get text")).text).toBe("✓ get text\nthe start\n[text cut at 9 characters: 100 more not shown]");
    expect((await old("get text --offset 0")).text).toContain("\nthe start\n");
    expect((await old("get text", { maxOutputChars: 80 })).text).not.toContain("--offset");
  });
});

describe("--offset is checked before any step runs", () => {
  it.each([
    ["get text --offset -1", /get text: --offset takes a whole number of characters, 0 or more/],
    ["get text --offset 1.5", /--offset takes a whole number/],
    ["get text --offset 20,000", /--offset takes a whole number/],
    ["get text --offset 99999999999999999999", /--offset takes a whole number/],
    ["get links --offset x", /get links: --offset takes a whole number of links, 0 or more/],
    ["get text --offset", /--offset needs a value <n>/],
    ["get url --offset 5", /get url: takes no --offset/],
    ["get title --offset 5", /get title: takes no --offset/],
    ["get count p --offset 5", /get count: takes no --offset/],
  ])("%s", async (line, message) => {
    const { calls, browser } = page("text");

    const reply = await browser(`get text\n${line}`);

    expect(reply.text).toMatch(/No steps ran\.$/);
    expect(reply.text).toMatch(message);
    expect(calls).toEqual([]);
  });
});

describe("the cap on a whole call", () => {
  const LINES = Array.from({ length: 2000 }, (_, i) => `Line ${i} of the page`).join("\n");

  /** The text of the last step in a reply, without its ✓ line and the notes below it. */
  const lastPart = (text: string) => text.slice(text.lastIndexOf("✓ ")).replace(/^.*\n/, "").replace(/(^|\n)\[[^\n]*\]$/, "");

  it.each([
    ["lines", LINES],
    ["no line breaks", "x".repeat(45_000)],
    ["emoji", "😀".repeat(22_000)],
  ])("gives the offset where it cut the step's text, so nothing is skipped: %s", async (_, text) => {
    const { browser } = page(text);
    const first = (await browser("get text e1")).text;
    const at = Number(nextCommand(first)!.split(" ").at(-1));

    // Both parts in one call are too much: the second is cut by the call's cap, its own note with it.
    const both = (await browser(`get text e1\nget text e2 --offset ${at}`)).text;

    expect(both.length).toBeLessThanOrEqual(MAX_OUTPUT_CHARS);
    const shown = lastPart(both);
    const next = at + shown.length;
    expect(text.slice(at, next)).toBe(shown);
    expect(both).toMatch(/\[output cut at 25,000 characters: [\d,]+ more not shown\. Read on from there with `[^`]*`\]$/);
    expect(nextCommand(both)).toBe(`get text e2 --offset ${next}`);
    expect(both).toMatch(/\[text cut at [\d,]+ characters: [\d,]+ more not shown\. Read on with `get text e1 --offset \d+`\]\n✓ get text e2/);
  });

  it("counts only the links it shows whole", async () => {
    const ads = Array.from({ length: 900 }, (_, i) => ({ text: `Ad ${i}`, url: `https://a.test/${"p".repeat(i % 30)}` }));
    const { browser } = linksPage(ads);

    for (const maxOutputChars of [200, 301, 302, 303, 304, 5000]) {
      const { text } = await browser("get links --offset 10", { maxOutputChars });

      expect(text.length).toBeLessThanOrEqual(maxOutputChars);
      const shown = lastPart(text).split("\n");
      const next = Number(nextCommand(text)!.split(" ").at(-1));
      expect(shown.slice(0, next - 10)).toEqual(ads.slice(10, next).map(describeLink));
      expect(next).toBeGreaterThan(10);
    }
  });

  it("counts no option it does not show, not even an empty one", async () => {
    const options = ["", ...Array.from({ length: 50 }, (_, i) => `Option ${i}`)];
    const { browser } = fixture({
      [ExtensionMethods.value]: ({ offset = 0 }) => ({ kind: "options", ...optionsPart(options, offset, 20_000) }),
    });

    const { text } = await browser("get value e8", { maxOutputChars: 116 });

    expect(text).toMatch(/^✓ get value e8\n\[output cut at 116 characters: [\d,]+ more not shown\. Read on from there with `get value e8 --offset 0`\]$/);
  });

  it("when it cuts only the step's own note, gives that note's offset", async () => {
    const { browser } = page("x".repeat(300), 100);

    const { text } = await browser("get text\nhelp", { maxOutputChars: 215 });

    expect(text).toMatch(/^✓ get text\nx{100}\n\[output cut at 215 characters: [\d,]+ more not shown\. Read on from there with `get text --offset 100`\]$/);
  });

  it("gives no offset when the cut falls in another command's output", async () => {
    const { browser } = page(LINES);

    const help = (await browser("help get", { maxOutputChars: 500 })).text;
    expect(help).toMatch(/\n\[output cut at 500 characters: [\d,]+ more not shown\]$/);
  });

  it("keeps a later step's failure below the note", async () => {
    const { browser } = page(LINES);

    const { text } = await browser("get text\nget url", { maxOutputChars: 1000 });

    expect(text.length).toBeLessThanOrEqual(1000);
    expect(text).toMatch(/Read on from there with `get text --offset \d+`\]\n✗ step 2 of 2 failed: get url\n/);
  });

  it("holds for a very long target too, which the note then leaves out", async () => {
    const { browser } = page(LINES);
    expect(nextCommand((await browser(`get text #${"x".repeat(1000)}`)).text)).toMatch(/^get text #x{1000} --offset \d+$/);

    const { text } = await browser(`get text "#${"x".repeat(3000)}"`, { maxOutputChars: 1000 });

    expect(text.length).toBeLessThanOrEqual(1000);
    expect(text).toMatch(/Read on from there with the same command and --offset \d+\]$/);
  });
});

it("help get explains --offset, and that the page may change between two reads", async () => {
  const { text } = await page("").browser("help get");

  expect(text).toContain("Usage: get <what> [<target>] [--offset <n>]");
  expect(text).toMatch(/--offset <n>/);
  expect(text).toMatch(/page can change between two (reads|calls)/);
});
