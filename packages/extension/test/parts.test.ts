import { describe, expect, it } from "vitest";
import { optionsPart, textPart } from "../src/parts.ts";

/** Every part of `text`, each read from where the one before it ended. */
function readThrough(text: string, max: number): string[] {
  const parts: string[] = [];
  let offset = 0;
  for (;;) {
    const part = textPart(text, offset, max);
    expect(part.offset).toBe(offset);
    parts.push(part.text);
    if (part.cut === 0) return parts;
    offset += part.text.length;
    expect(part.text.length + part.cut).toBe(text.length - part.offset);
    if (parts.length > text.length) throw new Error("reading on never ends");
  }
}

describe("textPart", () => {
  it("gives the text from the offset on, and how much is left after it", () => {
    expect(textPart("abcdefghij", 0, 4)).toEqual({ offset: 0, text: "abcd", cut: 6 });
    expect(textPart("abcdefghij", 4, 4)).toEqual({ offset: 4, text: "efgh", cut: 2 });
    expect(textPart("abcdefghij", 8, 4)).toEqual({ offset: 8, text: "ij", cut: 0 });
  });

  it("ends at a line break if one is near, and the next part starts with it", () => {
    expect(textPart("line one\nline two", 0, 12)).toEqual({ offset: 0, text: "line one", cut: 9 });
    expect(textPart("line one\nline two", 8, 12)).toEqual({ offset: 8, text: "\nline two", cut: 0 });
  });

  it.each([
    ["lines", "one\ntwo\n\nthree four five\nsix\n"],
    ["no line breaks", "x".repeat(50)],
    ["only line breaks", "\n".repeat(50)],
    ["emoji", "a😀😀b😀\n😀😀😀😀😀c😀"],
  ])("gives parts that join up to the whole text: %s", (_, text) => {
    for (const max of [2, 3, 7, 10]) {
      const parts = readThrough(text, max);
      expect(parts.join("")).toBe(text);
      for (const part of parts) {
        expect(part.length).toBeLessThanOrEqual(max);
        expect(part).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
      }
    }
  });

  it("starts at the whole character when the offset falls inside a surrogate pair", () => {
    expect(textPart("a😀b", 2, 10)).toEqual({ offset: 1, text: "😀b", cut: 0 });
  });

  it("is empty at the text's end when the offset is past it", () => {
    expect(textPart("abc", 3, 10)).toEqual({ offset: 3, text: "", cut: 0 });
    expect(textPart("abc", 900, 10)).toEqual({ offset: 3, text: "", cut: 0 });
  });
});

describe("optionsPart", () => {
  it("gives the options from the offset on that fit, whole, and how many are left", () => {
    const options = ["Red", "Green", "Blue"];
    expect(optionsPart(options, 0, 10)).toEqual({ offset: 0, selected: ["Red", "Green"], cut: 1 });
    expect(optionsPart(options, 2, 10)).toEqual({ offset: 2, selected: ["Blue"], cut: 0 });
    expect(optionsPart(options, 9, 10)).toEqual({ offset: 3, selected: [], cut: 0 });
  });

  it("cuts an option too long to fit by itself, so that reading on gets past it", () => {
    expect(optionsPart(["x".repeat(30), "Blue"], 0, 10)).toEqual({ offset: 0, selected: [`${"x".repeat(9)}…`], cut: 1 });
  });
});
