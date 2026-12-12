import { describe, expect, it } from "vitest";
import { ParseError } from "../src/parse.ts";
import { parseTarget } from "../src/target.ts";

const parse = (word: string) => parseTarget("get", word);

describe("parseTarget", () => {
  it("reads a Ref", () => {
    expect(parse("e12")).toEqual({ kind: "ref", ref: "e12" });
  });

  it.each([
    ["getByRole('button')", { kind: "role", role: "button" }],
    ['getByRole("button", {name: "Go"})', { kind: "role", role: "button", name: "Go" }],
    ["getByRole('button', { name: 'Go', exact: true })", { kind: "role", role: "button", name: "Go", exact: true }],
    ["getByRole('link', {'name': 'Home', \"exact\": false,})", { kind: "role", role: "link", name: "Home", exact: false }],
    ["getByLabel('Email')", { kind: "label", text: "Email" }],
    ["getByLabel('Email', {exact: true})", { kind: "label", text: "Email", exact: true }],
    ["getByText('Sign in')", { kind: "text", text: "Sign in" }],
    ["getByText('it\\'s \"here\"')", { kind: "text", text: `it's "here"` }],
    ["getByPlaceholder( 'Search' )", { kind: "placeholder", text: "Search" }],
  ])("reads the locator %s", (word, target) => {
    expect(parse(word)).toEqual(target);
  });

  it.each([
    ["button", "button"],
    ["#main .card > a", "#main .card > a"],
    ['input[name="email"]', 'input[name="email"]'],
    ["a:not([href])", "a:not([href])"],
  ])("reads anything else as a CSS selector: %s", (word, selector) => {
    expect(parse(word)).toEqual({ kind: "css", selector });
  });

  it.each([
    ["e0", /"e0" is not a Ref/],
    ["getByName('x')", /unknown locator getByName: use getByRole, getByLabel, getByText or getByPlaceholder/],
    ["getByRole", /getByRole needs its arguments in parentheses/],
    ["getByRole()", /getByRole needs a role/],
    ["getByRole('buton')", /"buton" is not an ARIA role/],
    ["getByRole(button)", /quote the role/],
    ["getByText('')", /getByText needs some text/],
    ["getByText('a', {name: 'b'})", /getByText takes no option "name": its options are exact/],
    ["getByRole('button', {nme: 'Go'})", /getByRole takes no option "nme": its options are name, exact/],
    ["getByRole('button', {exact: 'yes'})", /exact must be true or false/],
    ["getByRole('button', {name: true})", /name must be a quoted string/],
    ["getByRole('button', {name: 'a', name: 'b'})", /name given twice/],
    ["getByText('a', 'b')", /getByText takes text and then options in \{…\}/],
    ["getByText('a') x", /unexpected "x" after getByText\(…\)/],
    ["getByText('a", /unclosed ' quote/],
    ["getByRole('button', {name: 'Go'", /missing \}/],
    ["div[", /not a valid CSS selector/],
    ["a,,b", /not a valid CSS selector/],
  ])("rejects %s before any step runs", (word, message) => {
    expect(() => parse(word)).toThrow(ParseError);
    expect(() => parse(word)).toThrow(message);
  });

  it("says where to read about targets", () => {
    expect(() => parse("getByRole('buton')")).toThrow(/Run `help targets`/);
  });
});
