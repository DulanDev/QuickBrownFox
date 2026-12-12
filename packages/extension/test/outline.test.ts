import { describe, expect, it } from "vitest";
import { formatOutline, keepInteractive, limitDepth, type OutlineChild, type OutlineNode } from "../src/snapshot/outline.ts";

/** A node whose element is its own label, so tests can name Refs after it. */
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

/** Refs handed out in order of first sight, as the page's registry does. */
function refs(): (element: string) => string {
  const known = new Map<string, string>();
  return (element) => {
    if (!known.has(element)) known.set(element, `e${known.size + 1}`);
    return known.get(element)!;
  };
}

const format = (children: OutlineChild<string>[]) => formatOutline(children, refs());

describe("formatOutline", () => {
  it("writes one indented line per node, with role, name, props, Ref and value", () => {
    const page = [
      node("heading", "Sign up", [], { props: ["level=1"] }),
      node("form", "Sign up", [
        control("textbox", "Email", { value: "ada@example.com" }),
        control("checkbox", "Agree", { props: ["checked"] }),
        control("button", "Go", { props: ["disabled"] }),
      ]),
    ];
    expect(format(page)).toBe(
      [
        '- heading "Sign up" [level=1]',
        '- form "Sign up":',
        '  - textbox "Email" [ref=e1]: "ada@example.com"',
        '  - checkbox "Agree" [checked] [ref=e2]',
        '  - button "Go" [disabled] [ref=e3]',
      ].join("\n"),
    );
  });

  it("writes text as its own line, or inline when it is a node's only child", () => {
    const page = [
      node("paragraph", "", ["Hello, world."]),
      node("list", "", [node("listitem", "", ["One"]), node("listitem", "", ["Two ", control("link", "more")])]),
      "Loose text",
    ];
    expect(format(page)).toBe(
      [
        "- paragraph: Hello, world.",
        "- list:",
        "  - listitem: One",
        "  - listitem:",
        "    - text: Two",
        '    - link "more" [ref=e1]',
        "- text: Loose text",
      ].join("\n"),
    );
  });

  it("leaves out a nameless role and quotes names and values safely", () => {
    const page = [node("navigation", ""), control("textbox", 'Say "hi"', { value: "line 1\nline 2" })];
    expect(format(page)).toBe(['- navigation', '- textbox "Say \\"hi\\"" [ref=e1]: "line 1\\nline 2"'].join("\n"));
  });

  it("gives the same Ref to the same element each time", () => {
    const refFor = refs();
    const button = control("button", "Go");
    expect(formatOutline([button], refFor)).toBe('- button "Go" [ref=e1]');
    expect(formatOutline([control("link", "New"), button], refFor)).toBe(
      ['- link "New" [ref=e2]', '- button "Go" [ref=e1]'].join("\n"),
    );
  });

  it("writes nothing for an empty page", () => {
    expect(format([])).toBe("");
  });
});

describe("keepInteractive", () => {
  it("keeps interactive nodes and their labelled ancestors, and drops the rest", () => {
    const page = [
      node("heading", "Welcome", [], { props: ["level=1"] }),
      node("paragraph", "", ["Some text"]),
      node("navigation", "Main", [node("list", "", [node("listitem", "", [control("link", "Home")])])]),
      node("main", "", [
        node("form", "Sign up", [node("paragraph", "", ["Fill this in", control("textbox", "Email")])]),
        node("group", "", [control("button", "Go")]),
      ]),
    ];
    expect(format(keepInteractive(page))).toBe(
      [
        '- navigation "Main":',
        '  - link "Home" [ref=e1]',
        '- form "Sign up":',
        '  - textbox "Email" [ref=e2]',
        '- button "Go" [ref=e3]',
      ].join("\n"),
    );
  });

  it("keeps an interactive node's interactive children, and drops its text", () => {
    const select = node("combobox", "Colour", [control("option", "Red", { props: ["selected"] }), control("option", "Blue")], {
      interactive: true,
      value: "Red",
    });
    const link = node("link", "Docs", ["Docs"], { interactive: true });
    expect(format(keepInteractive([select, link]))).toBe(
      [
        '- combobox "Colour" [ref=e1]: "Red"',
        '  - option "Red" [selected] [ref=e2]',
        '  - option "Blue" [ref=e3]',
        '- link "Docs" [ref=e4]',
      ].join("\n"),
    );
  });

  it("drops a labelled ancestor that holds nothing interactive", () => {
    expect(keepInteractive([node("region", "News", [node("paragraph", "", ["Quiet day"])])])).toEqual([]);
  });
});

describe("limitDepth", () => {
  const page = [
    node("navigation", "Main", [node("list", "", [node("listitem", "", [control("link", "Home")])])]),
    control("button", "Go"),
  ];

  it("keeps nodes down to the given depth", () => {
    expect(format(limitDepth(page, 1))).toBe(['- navigation "Main"', '- button "Go" [ref=e1]'].join("\n"));
    expect(format(limitDepth(page, 2))).toBe(['- navigation "Main":', "  - list", '- button "Go" [ref=e1]'].join("\n"));
  });

  it("counts text as a level, as it is a line of its own", () => {
    expect(format(limitDepth([node("paragraph", "", ["Hi", control("link", "x")])], 1))).toBe("- paragraph");
  });

  it("works after keepInteractive, counting only what it kept", () => {
    expect(format(limitDepth(keepInteractive(page), 1))).toBe(['- navigation "Main"', '- button "Go" [ref=e1]'].join("\n"));
    expect(format(limitDepth(keepInteractive(page), 2))).toBe(
      ['- navigation "Main":', '  - link "Home" [ref=e1]', '- button "Go" [ref=e2]'].join("\n"),
    );
  });
});

describe("iframes", () => {
  /** An iframe's node: a line the frame's own Snapshot goes under. */
  const frame = (name: string) => node("iframe", name, [], { frame: true });

  /** The outline as text, and where each iframe's line is. */
  function formatWithFrames(children: OutlineChild<string>[]) {
    const frames: { element: string; line: number; indent: string; level: number }[] = [];
    const text = formatOutline(children, refs(), (element, at) => frames.push({ element, ...at }));
    return { text, frames };
  }

  it("writes an iframe as its line alone, and says where it is and at what level", () => {
    const page = [control("button", "Before"), node("form", "Pay", [frame("Payment")]), frame("")];

    expect(formatWithFrames(page)).toEqual({
      text: ['- button "Before" [ref=e1]', '- form "Pay":', '  - iframe "Payment"', "- iframe"].join("\n"),
      frames: [
        { element: "iframe:Payment", line: 2, indent: "  ", level: 2 },
        { element: "iframe:", line: 3, indent: "", level: 1 },
      ],
    });
  });

  it("keeps iframes under -i, as their content may be interactive", () => {
    const page = [node("paragraph", "", ["Hi"]), node("region", "Checkout", [frame("Payment")])];

    expect(format(keepInteractive(page))).toBe(['- region "Checkout":', '  - iframe "Payment"'].join("\n"));
  });

  it("keeps an iframe within the depth, and drops one below it", () => {
    const page = [node("form", "Pay", [frame("Payment")])];

    expect(format(limitDepth(page, 1))).toBe('- form "Pay"');
    expect(format(limitDepth(page, 2))).toBe(['- form "Pay":', '  - iframe "Payment"'].join("\n"));
  });
});
