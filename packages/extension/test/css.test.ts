import { describe, expect, it } from "vitest";
import { matchesAcross, splitSelector, type SelectorTree } from "../src/snapshot/css.ts";

describe("splitSelector", () => {
  it("splits a selector list into compounds joined by combinators", () => {
    expect(splitSelector("form#signup input, .card > button + a ~ p")).toEqual([
      [{ compound: "form#signup" }, { combinator: " ", compound: "input" }],
      [{ compound: ".card" }, { combinator: ">", compound: "button" }, { combinator: "+", compound: "a" }, { combinator: "~", compound: "p" }],
    ]);
  });

  it("leaves brackets, parentheses, strings and escapes whole", () => {
    expect(splitSelector(`a[title="x > y, z"] :is(b c, d)  e\\ f`)).toEqual([
      [{ compound: `a[title="x > y, z"]` }, { combinator: " ", compound: ":is(b c, d)" }, { combinator: " ", compound: "e\\ f" }],
    ]);
  });

  it("reads combinators with or without spaces around them", () => {
    expect(splitSelector("a>b  >  c")).toEqual([[{ compound: "a" }, { combinator: ">", compound: "b" }, { combinator: ">", compound: "c" }]]);
  });

  it("gives up on a selector it cannot split, so the caller falls back to the browser's own matching", () => {
    expect(splitSelector("a >")).toBeUndefined();
    expect(splitSelector("> a")).toBeUndefined();
    expect(splitSelector("a,,b")).toBeUndefined();
  });
});

/**
 * A tree of elements named by path, such as `host/shadow-button`: an element
 * matches a compound equal to the last part of its name, and its parent is
 * the path before it. Siblings are listed in order.
 */
function tree(siblings: string[][]): SelectorTree<string> {
  return {
    matches: (element, compound) => element.split("/").at(-1) === compound,
    parent: (element) => (element.includes("/") ? element.slice(0, element.lastIndexOf("/")) : null),
    previous: (element) => {
      const row = siblings.find((r) => r.includes(element));
      const at = row?.indexOf(element) ?? -1;
      return at > 0 ? row![at - 1]! : null;
    },
  };
}

describe("matchesAcross", () => {
  const t = tree([["page/card/a", "page/card/b", "page/card/c"]]);
  const match = (element: string, selector: string) => matchesAcross(element, splitSelector(selector)!, t);

  it("matches descendant and child combinators through the given parents", () => {
    expect(match("page/card/a", "page a")).toBe(true);
    expect(match("page/card/a", "card > a")).toBe(true);
    expect(match("page/card/a", "page > a")).toBe(false);
    expect(match("page/card/a", "nowhere a")).toBe(false);
  });

  it("backtracks to find an ancestor that fits the rest of the selector", () => {
    const deep = tree([]);
    // `x > y z`: the first y above z is not a child of x, but a higher one is.
    expect(matchesAcross("x/y/w/y/z", splitSelector("x > y z")!, deep)).toBe(true);
    expect(matchesAcross("q/y/w/y/z", splitSelector("x > y z")!, deep)).toBe(false);
  });

  it("matches sibling combinators", () => {
    expect(match("page/card/b", "a + b")).toBe(true);
    expect(match("page/card/c", "a + c")).toBe(false);
    expect(match("page/card/c", "a ~ c")).toBe(true);
    expect(match("page/card/a", "b ~ a")).toBe(false);
  });

  it("matches when any selector of a list matches", () => {
    expect(match("page/card/c", "nope, card c")).toBe(true);
  });
});
