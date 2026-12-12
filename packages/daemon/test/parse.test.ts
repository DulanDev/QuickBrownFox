import { describe, expect, it } from "vitest";
import { parseCommandLine, tokenize, type CommandShape } from "../src/parse.ts";

const commands: CommandShape[] = [
  { name: "status" },
  {
    name: "fill",
    args: [{ name: "target", required: true }, { name: "text", required: true, secret: true }],
    flags: [{ name: "submit", summary: "Submit the form." }],
  },
  {
    name: "snapshot",
    args: [{ name: "scope" }],
    flags: [
      { name: "interactive", short: "i", summary: "Only interactive elements." },
      { name: "depth", short: "d", value: "<n>", summary: "Limit the depth." },
    ],
  },
  { name: "scroll", args: [{ name: "amount" }] },
  { name: "find", args: [{ name: "words", required: true, rest: true }] },
];
const lookup = (name: string) => commands.find((c) => c.name === name);
const parse = (line: string) => parseCommandLine(line, lookup);

describe("tokenize", () => {
  it("splits on any run of whitespace", () => {
    expect(tokenize("  click \t e12  ").map((t) => t.text)).toEqual(["click", "e12"]);
  });

  it("groups double-quoted words, with \\\" and \\\\ as escapes", () => {
    expect(tokenize(String.raw`type "say \"hi\" \\ now"`).map((t) => t.text)).toEqual([
      "type",
      String.raw`say "hi" \ now`,
    ]);
  });

  it("keeps other backslashes inside double quotes, so paths and regexes survive", () => {
    expect(tokenize(String.raw`find "C:\temp\d+"`)[1]!.text).toBe(String.raw`C:\temp\d+`);
  });

  it("takes single-quoted text literally", () => {
    expect(tokenize(String.raw`fill e1 'a "b" \n'`)[2]!.text).toBe(String.raw`a "b" \n`);
  });

  it("joins quoted parts to the text next to them", () => {
    expect(tokenize(`a"b c"d`).map((t) => t.text)).toEqual(["ab cd"]);
  });

  it("keeps an empty quoted string as an empty word", () => {
    expect(tokenize(`fill e1 ""`).map((t) => t.text)).toEqual(["fill", "e1", ""]);
  });

  it("makes the next character literal after a backslash outside quotes", () => {
    expect(tokenize(String.raw`find a\ b`).map((t) => t.text)).toEqual(["find", "a b"]);
  });

  it("reads a locator as one word, keeping its quotes and spaces", () => {
    expect(tokenize(`get text getByRole('button', {name: "Go (now)"}) --x`).map((t) => t.text)).toEqual([
      "get",
      "text",
      `getByRole('button', {name: "Go (now)"})`,
      "--x",
    ]);
  });

  it("keeps a locator's escapes for the locator to read", () => {
    expect(tokenize(String.raw`get text getByText('it\'s')`)[2]!.text).toBe(String.raw`getByText('it\'s')`);
  });

  it("fails on a locator whose parenthesis never closes", () => {
    expect(() => tokenize(`get text getByText('a'`)).toThrow(/unclosed \( in getByText/);
  });

  it("reads parentheses in other words as plain text", () => {
    expect(tokenize(`fill e1 a(b c`).map((t) => t.text)).toEqual(["fill", "e1", "a(b", "c"]);
  });

  it("marks quoted words", () => {
    expect(tokenize(`fill "--submit" x`).map((t) => t.quoted)).toEqual([false, true, false]);
  });
});

describe("parseCommandLine", () => {
  it("parses a bare command", () => {
    expect(parse("status")).toEqual({ name: "status", args: [], flags: {} });
  });

  it("parses quoted arguments and a boolean flag", () => {
    expect(parse(`fill e5 "John Smith" --submit`)).toEqual({
      name: "fill",
      args: ["e5", "John Smith"],
      flags: { submit: true },
    });
  });

  it("accepts flags anywhere in the line", () => {
    expect(parse(`fill --submit e5 x`).flags).toEqual({ submit: true });
  });

  it("parses short flags and flags with values, separate or after =", () => {
    expect(parse("snapshot -i --depth 3 main")).toEqual({
      name: "snapshot",
      args: ["main"],
      flags: { interactive: true, depth: "3" },
    });
    expect(parse("snapshot --depth=4").flags).toEqual({ depth: "4" });
    expect(parse("snapshot -d 2").flags).toEqual({ depth: "2" });
  });

  it("treats quoted words, words after --, and negative numbers as arguments", () => {
    expect(parse(`fill e1 "--submit"`).args).toEqual(["e1", "--submit"]);
    expect(parse(`fill e1 -- --submit`).args).toEqual(["e1", "--submit"]);
    expect(parse(`scroll -500`).args).toEqual(["-500"]);
  });

  it("gives a rest argument every remaining word", () => {
    expect(parse("find sign in now").args).toEqual(["sign", "in", "now"]);
  });

  it.each([
    [`fill e1 "abc`, /unclosed " quote.*`help`/],
    [`fill e1 'abc`, /unclosed ' quote.*`help`/],
    ["fill e1", /fill: missing <text>.*`help fill`/],
    ["fill e1 x y", /fill: too many arguments: expected at most 2\..*`help fill`/],
    ["snapshot --nope", /snapshot: unknown flag --nope.*`help snapshot`/],
    ["snapshot --nope=1", /snapshot: unknown flag --nope\..*`help snapshot`/],
    ["fill e1 -hunter2", /fill: unknown flag\. Quote an argument that starts with "-"\..*`help fill`/],
    ["fill e1 x --submit=yes", /--submit takes no value/],
    ["fill e1 x --submit --submit", /--submit given twice/],
    ["snapshot --depth", /--depth needs a value <n>.*`help snapshot`/],
    ["snapshot --depth -i", /--depth needs a value <n>/],
    ["status extra", /status: too many arguments: expected at most 0/],
  ])("rejects %s with a message that points at help", (line, message) => {
    expect(() => parse(line)).toThrow(message);
  });

  it("rejects an unknown command and suggests help", () => {
    expect(() => parse("teleport home")).toThrow('unknown command "teleport". Run `help` for the list of commands.');
  });

  it("rejects an empty line", () => {
    expect(() => parse("   ")).toThrow(/empty command/);
  });
});
