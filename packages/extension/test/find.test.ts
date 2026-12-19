import { describe, expect, it } from "vitest";
import { findMatches, formatMatch, normalizeQuery, type FindMatch } from "../src/snapshot/find.ts";
import type { OutlineChild, OutlineNode } from "../src/snapshot/outline.ts";

/** A node whose element is its own label, so tests can name matches after it. */
function node(
  role: string,
  name: string,
  children: OutlineChild<string>[] = [],
  extra: Partial<OutlineNode<string>> = {},
): OutlineNode<string> {
  return { role, name, props: [], interactive: false, element: `${role}:${name}`, children, ...extra };
}
const control = (role: string, name: string, extra: Partial<OutlineNode<string>> = {}) =>
  node(role, name, [], { interactive: true, ...extra });

/** What each match points at: a node's element, or a narrowed element in brackets. */
const where = (matches: FindMatch<string>[]) => matches.map((m) => ("node" in m ? m.node.element : `[${m.element}]`));

/** No element narrower than the container holds the text. */
const nowhere = () => [];

const find = (outline: OutlineChild<string>[], text: string, narrow: (container: string) => string[] = nowhere) =>
  where(findMatches(outline, "body", normalizeQuery(text), narrow));

describe("normalizeQuery", () => {
  it("ignores case and runs of white space", () => {
    expect(normalizeQuery("  Sign\n  IN ")).toBe("sign in");
  });
});

describe("findMatches", () => {
  it("finds nodes by accessible name or text, ignoring case", () => {
    const page = [
      control("button", "Sign in"),
      node("paragraph", "", ["Please SIGN IN to continue."]),
      control("link", "Register"),
    ];
    expect(find(page, "sign in")).toEqual(["button:Sign in", "paragraph:"]);
  });

  it("returns only the innermost node for a piece of text, not its ancestors", () => {
    const page = [
      node("main", "", [
        node("region", "Sign in", [node("heading", "Sign in", [], { props: ["level=2"] }), control("button", "Sign in")]),
        node("list", "", [node("listitem", "", [control("link", "Sign in with GitHub")])]),
      ]),
    ];
    expect(find(page, "sign in")).toEqual(["heading:Sign in", "button:Sign in", "link:Sign in with GitHub"]);
  });

  it("returns a node whose text spans its children when no child holds it all", () => {
    const page = [node("paragraph", "", ["Please ", control("link", "sign"), " in now"])];
    expect(find(page, "sign in")).toEqual(["paragraph:"]);
  });

  it("does not join the text of neighbouring nodes into one word", () => {
    const page = [node("main", "", [node("heading", "Sign"), node("paragraph", "", ["in"])])];
    expect(find(page, "signin")).toEqual([]);
  });

  it("narrows text that sits in a container among other nodes to the innermost element holding it", () => {
    const page = [node("main", "", [control("button", "Go"), "Sign in below"])];
    expect(find(page, "sign in", (container) => (container === "main:" ? ["div"] : []))).toEqual(["[div]"]);
    // With no narrower element, the container itself is the match.
    expect(find(page, "sign in")).toEqual(["main:"]);
  });

  it("narrows text at the top of the page, outside any node", () => {
    const page = [control("button", "Go"), "Sign in below"];
    expect(find(page, "sign in", (container) => (container === "body" ? ["div"] : []))).toEqual(["[div]"]);
    expect(find(page, "sign in")).toEqual(["[body]"]);
  });

  it("keeps matches in nodes and in loose text side by side", () => {
    const page = [node("main", "", [control("button", "Sign in"), "or sign in later"])];
    expect(find(page, "sign in", (container) => (container === "main:" ? ["p.later"] : []))).toEqual([
      "button:Sign in",
      "[p.later]",
    ]);
  });

  it("finds nothing when nothing holds the text", () => {
    expect(find([control("button", "Go"), "Hello"], "sign in")).toEqual([]);
    expect(find([], "sign in")).toEqual([]);
  });
});

describe("formatMatch", () => {
  const refFor = (element: string) => `e${element.length}`;

  it("writes a node's line with its Ref, whether or not the Snapshot gives it one", () => {
    expect(formatMatch(control("button", "Sign in", { props: ["disabled"] }), refFor)).toBe('- button "Sign in" [disabled] [ref=e14]');
    expect(formatMatch(node("heading", "Sign in", [], { props: ["level=2"] }), refFor)).toBe('- heading "Sign in" [level=2] [ref=e15]');
  });

  it("writes a node's text after it, flattened onto one line, but not its children's lines", () => {
    const paragraph = node("paragraph", "", ["Please ", control("link", "sign"), " in now"]);
    expect(formatMatch(paragraph, refFor)).toBe("- paragraph [ref=e10]: Please sign in now");
    const region = node("region", "Account", [node("heading", "Sign in"), control("button", "Go")]);
    expect(formatMatch(region, refFor)).toBe('- region "Account" [ref=e14]: Sign in Go');
  });

  it("keeps a field's value, and leaves out text that only repeats the name", () => {
    expect(formatMatch(control("textbox", "Email", { value: "ada@example.com" }), refFor)).toBe(
      '- textbox "Email" [ref=e13]: "ada@example.com"',
    );
    expect(formatMatch(node("link", "Sign in", ["Sign in"]), refFor)).toBe('- link "Sign in" [ref=e12]');
  });

  it("leaves out a name that only repeats the text it holds, as a table row's does", () => {
    const row = node("row", "179 points by ada | 3 comments", [node("cell", "179 points by ada | 3 comments", ["179 points by ", control("link", "ada"), " | ", control("link", "3 comments")])]);
    expect(formatMatch(row, refFor)).toBe("- row [ref=e34]: 179 points by ada | 3 comments");
  });

  it("cuts long text short", () => {
    const line = formatMatch(node("paragraph", "", ["word ".repeat(200)]), refFor);
    expect(line.length).toBeLessThan(260);
    expect(line).toMatch(/word…$/);
  });
});
