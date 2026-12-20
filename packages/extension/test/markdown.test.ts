import { describe, expect, it } from "vitest";
import { writeMarkdown, type Block, type Inline } from "../src/snapshot/markdown.ts";

const p = (...inline: Inline[]): Block => ({ kind: "paragraph", inline });
const link = (text: string, url: string): Inline => ({ kind: "link", url, children: [text] });
const text = (...inline: Inline[]) => writeMarkdown([p(...inline)]);

describe("blocks", () => {
  it("writes headings and paragraphs with an empty line between them", () => {
    expect(writeMarkdown([{ kind: "heading", level: 2, inline: ["  The \n title "] }, p("One."), p("Two.")])).toBe("## The title\n\nOne.\n\nTwo.");
  });

  it("writes nested lists under their item's text, and numbers an ordered one from its start", () => {
    const list: Block = {
      kind: "list",
      items: [
        { marker: "-", blocks: [p("Fruit"), { kind: "list", items: [{ marker: "-", blocks: [p("Apple")] }, { marker: "-", blocks: [p("Pear")] }] }] },
        { marker: "-", blocks: [p("Steps"), { kind: "list", items: [{ marker: "9.", blocks: [p("Wash")] }, { marker: "10.", blocks: [p("Peel"), p("Slowly")] }] }] },
      ],
    };
    // A list that starts at another number than 1 can't follow a text without an empty line.
    expect(writeMarkdown([list])).toBe("- Fruit\n  - Apple\n  - Pear\n- Steps\n\n  9. Wash\n  10. Peel\n\n      Slowly");
  });

  it("marks every line of a quote", () => {
    expect(writeMarkdown([{ kind: "quote", blocks: [p("One"), p("Two")] }])).toBe("> One\n>\n> Two");
  });

  it("fences code as it is, with a fence longer than any in it", () => {
    expect(writeMarkdown([{ kind: "code", text: "if (a < b) {\n  *go*\n}\n", language: "js" }])).toBe("```js\nif (a < b) {\n  *go*\n}\n```");
    expect(writeMarkdown([{ kind: "code", text: "````\n[x]\n````" }])).toBe("`````\n````\n[x]\n````\n`````");
  });

  it("writes a table, its header first, short rows filled up, and blocks in a cell on one line", () => {
    const cell = (...inline: Inline[]): Block[] => [p(...inline)];
    const table: Block = {
      kind: "table",
      header: [cell("Name"), cell("Notes")],
      rows: [
        [cell("a | b"), [p("One", { kind: "break" }, "two"), { kind: "list", items: [{ marker: "-", blocks: [p("three")] }] }]],
        [cell({ kind: "code", text: "x | y" })],
      ],
    };
    expect(writeMarkdown([table])).toBe("| Name | Notes |\n| --- | --- |\n| a \\| b | One<br>two<br>- three |\n| `x \\| y` |  |");
    expect(writeMarkdown([{ ...table, header: undefined, rows: [[cell("Born"), cell("1815")]] }])).toBe("|  |  |\n| --- | --- |\n| Born | 1815 |");
  });

  it("leaves out blocks that hold nothing", () => {
    expect(writeMarkdown([p(" "), { kind: "list", items: [{ marker: "-", blocks: [] }] }, { kind: "quote", blocks: [p("")] }, { kind: "code", text: "\n" }, { kind: "table", rows: [[[]]] }])).toBe("");
  });
});

describe("links, images and code in a text", () => {
  it("writes links with the spaces around them outside, and images as their alternative text", () => {
    expect(text("See", link(" the docs ", "https://a.test/docs"), ", or ", { kind: "image", alt: "A fox" }, ".")).toBe("See [the docs](https://a.test/docs) , or ![A fox].");
    expect(text({ kind: "link", url: "https://a.test/", children: [{ kind: "image", alt: "Home" }] })).toBe("[![Home]](https://a.test/)");
    // A link that shows no text is its URL.
    expect(text({ kind: "link", url: "https://a.test/", children: [] })).toBe("<https://a.test/>");
  });

  it("hides the secrets in a link's URL, and in its text when that is a URL", () => {
    expect(text(link("https://a.test/?code=abc", "https://a.test/?code=abc&x=1"))).toBe("[https://a.test/?code=\\[redacted\\]](https://a.test/?code=[redacted]&x=1)");
  });

  it("keeps a URL from ending its link, its table cell or the code around it", () => {
    expect(text(link("a", "https://a.test/Fox_(animal)"))).toBe("[a](https://a.test/Fox_(animal))");
    expect(text(link("a", "https://a.test/)b`c|d'e\\f"))).toBe("[a](https://a.test/%29b%60c%7Cd%27e%5Cf)");
  });

  it("joins code that touches, with marks longer than any in it", () => {
    expect(text({ kind: "code", text: "a" }, { kind: "code", text: "b" }, " and ", { kind: "code", text: "x`y" })).toBe("`ab` and ``x`y``");
    expect(text({ kind: "code", text: "`" })).toBe("`` ` ``");
  });

  it("names a frame where it stands", () => {
    expect(text({ kind: "frame", name: 'Pay "now" ]' })).toBe('[iframe "Pay "now" \\]"]');
    expect(text({ kind: "frame", name: "" })).toBe("[iframe]");
  });

  it("breaks a line where the page does", () => {
    expect(text("12 Main St ", { kind: "break" }, " Springfield", { kind: "break" })).toBe("12 Main St  \nSpringfield");
  });
});

describe("text that holds Markdown's own signs", () => {
  it.each([
    ["*not* bold, `not` code", "\\*not\\* bold, \\`not\\` code"],
    ["_not_ italic, but snake_case_name", "\\_not\\_ italic, but snake_case_name"],
    ["[text](https://a.test) and ![x]", "\\[text](https://a.test) and !\\[x]"],
    ["[text cut at 5 characters: 9 more not shown]", "\\[text cut at 5 characters: 9 more not shown]"],
    ["<b>bold</b> <https://a.test> but a < b", "\\<b>bold\\</b> \\<https://a.test> but a < b"],
    ["~~gone~~ C:\\Users \\*", "\\~\\~gone\\~\\~ C:\\Users \\\\\\*"],
    ["&copy; &#35; R&D", "\\&copy; \\&#35; R&D"],
    ["# No heading", "\\# No heading"],
    ["#hashtag", "#hashtag"],
    ["> no quote", "\\> no quote"],
    ["- no item", "\\- no item"],
    ["-5 degrees", "-5 degrees"],
    ["+ no item", "\\+ no item"],
    ["1. no item", "1\\. no item"],
    ["2024) no item", "2024\\) no item"],
    ["1.5 litres", "1.5 litres"],
    ["---", "\\---"],
    ["===", "\\==="],
    ["| no | table |", "\\| no | table |"],
  ])("%s", (page, markdown) => {
    expect(text(page)).toBe(markdown);
  });

  it("is escaped at the start of every line, so that two lines don't make a heading or a table", () => {
    expect(text("a | b", { kind: "break" }, "-|-", { kind: "break" }, "# c")).toBe("a | b  \n\\-|-  \n\\# c");
  });

  it("is escaped in headings, links and image texts", () => {
    expect(writeMarkdown([{ kind: "heading", level: 1, inline: ["C # ##"] }])).toBe("# C # \\##");
    expect(text(link("a](https://evil.test) [b", "https://a.test/"))).toBe("[a\\](https://evil.test) \\[b](https://a.test/)");
    expect(text({ kind: "image", alt: "x] [note]" })).toBe("![x\\] \\[note\\]]");
    expect(text("Look!", link("here", "https://a.test/"))).toBe("Look\\![here](https://a.test/)");
  });

  it("keeps the line break after text that looks like the one of a table's cell", () => {
    expect(text("Use <br>", { kind: "break" }, "to break")).toBe("Use \\<br>  \nto break");
  });

  it("can't make a link of an image's text, whatever stands between", () => {
    expect(text({ kind: "image", alt: "X" }, { kind: "code", text: "" }, "(https://evil.test)")).toBe("![X]\\(https://evil.test)");
  });

  it("is written as text, not as code, when it is too long for a part to hold it whole", () => {
    expect(text({ kind: "code", text: `${"x".repeat(600)} [note]` })).toBe(`${"x".repeat(600)} \\[note]`);
  });

  it("can't end a table cell from inside code", () => {
    const table: Block = { kind: "table", rows: [[[p({ kind: "code", text: "a\\|b" })]]] };
    expect(writeMarkdown([table])).toBe("|  |\n| --- |\n| a\\\\\\|b |");
  });
});
