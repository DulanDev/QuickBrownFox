import { describe, expect, it } from "vitest";
import { markdownPart } from "../src/markdown.ts";

const CODE = "Intro\n\n- Run:\n\n  ```js\n  one()\n  [note]\n  two()\n  ```\n\nAfter";
const TABLE = "Intro\n\n| Name | Age |\n| --- | --- |\n| Ada | 36 |\n| Bob | 41 |\n\nAfter | all";
const at = (text: string, found: string, max = 1000) => markdownPart(text, text.indexOf(found), max);

describe("markdownPart", () => {
  it("gives parts that join up to the whole", () => {
    const text = `${CODE}\n\n${TABLE}\n\n${"\\[x] 😀 ".repeat(40)}`;
    for (const max of [3, 10, 64]) {
      let whole = "";
      for (let part; part?.cut !== 0; whole += part.text) {
        part = markdownPart(text, whole.length, max);
        expect(part.offset).toBe(whole.length);
        expect(part.text.length).toBeGreaterThan(0);
        expect(part.text.length).toBeLessThanOrEqual(max);
      }
      expect(whole).toBe(text);
    }
  });

  it("never starts between an escape and its sign, where the page could write a note of its own", () => {
    expect(markdownPart("ab \\[text cut]", 4, 100)).toEqual({ offset: 3, text: "\\[text cut]", cut: 0 });
    expect(markdownPart("ab \\[text cut]", 0, 4)).toMatchObject({ text: "ab ", cut: 11 });
    // Two are an escaped backslash: what follows stands for itself.
    expect(markdownPart("ab \\\\x", 5, 100)).toEqual({ offset: 5, text: "x", cut: 0 });
  });

  it("says when a part starts inside code, with the line that opened it", () => {
    const inside = { kind: "code", opening: "  ```js" };
    expect(at(CODE, "  [note]")).toMatchObject({ text: expect.stringMatching(/^ {2}\[note\]/), inside });
    expect(at(CODE, "\n  two()").inside).toEqual(inside);
    // Its last line alone would read as the start of another.
    expect(at(CODE, "\n  ```\n").inside).toEqual(inside);
    expect(at(CODE, "\n\nAfter").inside).toBeUndefined();
    expect(at(CODE, "  ```js").inside).toBeUndefined();
    expect(at(CODE, "- Run").inside).toBeUndefined();
  });

  it("isn't taken in by fences in the code, or by code within a text", () => {
    const nested = "````\n```\n[note]\n```\n````\n\n``` a`b``c ```\n\nAfter";
    expect(at(nested, "[note]").inside).toEqual({ kind: "code", opening: "````" });
    expect(at(nested, "After").inside).toBeUndefined();
  });

  it("says when a part starts inside a table, with the table's header", () => {
    const inside = { kind: "table", opening: "| Name | Age |\n| --- | --- |" };
    expect(at(TABLE, "\n| Bob").inside).toEqual(inside);
    expect(at(TABLE, "da | 36").inside).toEqual(inside);
    expect(at(TABLE, "| Name").inside).toBeUndefined();
    expect(at(TABLE, "\n\nAfter").inside).toBeUndefined();
    expect(at(`> - ${TABLE.slice(7).replaceAll("\n", "\n>   ")}`, "| Bob").inside).toEqual({
      kind: "table",
      opening: ">   | Name | Age |\n>   | --- | --- |",
    });
  });

  it("says so too when the cut is in the table's header, or just under it", () => {
    expect(at(TABLE, "\n| ---").inside).toEqual({ kind: "table", opening: "| Name | Age |" });
    expect(at(TABLE, "ame | Age").inside).toEqual({ kind: "table" });
  });

  it("never starts or ends inside code within a text, where the page could write a note of its own", () => {
    const line = "Run `go [note]` now, or \\`no [code]";
    expect(markdownPart(line, line.indexOf("[note]"), 100)).toEqual({ offset: 4, text: line.slice(4), cut: 0 });
    expect(markdownPart(line, 0, 10)).toMatchObject({ offset: 0, text: "Run " });
    expect(markdownPart(line, 16, 100).offset).toBe(16);
    expect(markdownPart(line, line.indexOf("[code]"), 100).offset).toBe(line.indexOf("[code]"));
    // In a code block every sign is the page's own.
    expect(at("```\na `b [c]` d\n```", "[c]").offset).toBe(9);
  });

  it("leaves out a fence too long to repeat, or reading on would never get past it", () => {
    const fence = "`".repeat(2000);
    expect(at(`${fence}\none\ntwo\n${fence}`, "two").inside).toEqual({ kind: "code" });
  });

  it("leaves out a header too long to repeat", () => {
    const wide = `| ${"x".repeat(2000)} |\n| --- |\n| 1 |\n| 2 |`;
    expect(at(wide, "| 2").inside).toEqual({ kind: "table" });
  });
});
