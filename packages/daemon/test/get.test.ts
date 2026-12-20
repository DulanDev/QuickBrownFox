import { ErrorCodes, ExtensionMethods, RpcError, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

interface Call {
  method: string;
  params: Record<string, unknown>;
}

/**
 * A Session on tab 7 with a fake extension. `answers` gives each method's
 * result, or a function of its params; every call is recorded.
 */
function fixture(answers: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      const answer = answers[method];
      return typeof answer === "function" ? answer(params) : answer;
    },
  } as unknown as RpcPeer;
  const session = new Session("Test App");
  session.currentTab = 7;
  const engine = { extension: () => extension, extensionPort: 1234, session };
  const browser = async (text: string) => {
    const reply = await callTool(engine, BROWSER_TOOL.name, { commands: text });
    return { text: reply.content.map((c) => c.text).join(""), isError: reply.isError === true };
  };
  return { calls, session, browser };
}

const SNAPSHOT = { text: '- button "Go" [ref=e1]', cut: 0, document: "doc-a" };

describe("get text with a target", () => {
  it("reads one element by its Ref, in the document the Session's Snapshot came from", async () => {
    const { calls, browser } = fixture({
      [ExtensionMethods.snapshot]: SNAPSHOT,
      [ExtensionMethods.text]: { text: "Go", cut: 0 },
    });

    const reply = await browser("snapshot\nget text e1");

    expect(reply.text).toBe('✓ snapshot\n- button "Go" [ref=e1]\n✓ get text e1\nGo');
    expect(calls.at(-1)).toEqual({
      method: ExtensionMethods.text,
      params: expect.objectContaining({ tabId: 7, target: { kind: "ref", ref: "e1", document: "doc-a" } }),
    });
  });

  it("sends a Ref without a document when the Session took no Snapshot of the tab", async () => {
    const { calls, session, browser } = fixture({
      [ExtensionMethods.snapshot]: SNAPSHOT,
      [ExtensionMethods.text]: { text: "x", cut: 0 },
    });
    await browser("snapshot");
    session.currentTab = 8;

    await browser("get text e3");

    expect(calls.at(-1)!.params.target).toEqual({ kind: "ref", ref: "e3" });
  });

  it("reads the whole page with no target, as before", async () => {
    const { calls, browser } = fixture({ [ExtensionMethods.text]: { text: "All of it", cut: 0 } });

    expect((await browser("get text")).text).toBe("✓ get text\nAll of it");
    expect(calls.at(-1)!.params).not.toHaveProperty("target");
  });

  it("says when the text was cut", async () => {
    const { browser } = fixture({ [ExtensionMethods.text]: { text: "abc", cut: 1234 } });

    expect((await browser("get text e2")).text).toBe(
      "✓ get text e2\nabc\n[text cut at 3 characters: 1,234 more not shown]",
    );
  });

  it("passes on the extension's stale Ref error", async () => {
    const { browser } = fixture({
      [ExtensionMethods.text]: () => {
        throw new RpcError(ErrorCodes.staleRef, "e1 is gone; take a new snapshot.");
      },
    });

    expect(await browser("get text e1")).toEqual({ isError: true, text: "✗ get text e1\ne1 is gone; take a new snapshot." });
  });
});

describe("Refs in frames", () => {
  const FRAMED = {
    text: '- button "Go" [ref=e1]\n- iframe "Pay":\n  - textbox "Card" [ref=f1e1]\n  - iframe:\n    - button "Pay" [ref=f2e1]',
    cut: 0,
    document: "doc-top",
    frames: { f1: "doc-pay", f2: "doc-inner" },
  };

  it("sends a frame's Ref with the document of the frame that gave it", async () => {
    const { calls, browser } = fixture({
      [ExtensionMethods.snapshot]: FRAMED,
      [ExtensionMethods.text]: { text: "Pay", cut: 0 },
    });

    const reply = await browser("snapshot\nget text f2e1\nget text f1e1\nget text e1");

    expect(reply.isError).toBe(false);
    expect(calls.filter((c) => c.method === ExtensionMethods.text).map((c) => c.params.target)).toEqual([
      { kind: "ref", ref: "f2e1", document: "doc-inner" },
      { kind: "ref", ref: "f1e1", document: "doc-pay" },
      { kind: "ref", ref: "e1", document: "doc-top" },
    ]);
  });

  it("sends a Ref without a document for a frame the Session's Snapshot did not show", async () => {
    const { calls, browser } = fixture({
      [ExtensionMethods.snapshot]: FRAMED,
      [ExtensionMethods.value]: { kind: "text", text: "", cut: 0 },
    });

    await browser("snapshot\nget value f9e1");

    expect(calls.at(-1)!.params.target).toEqual({ kind: "ref", ref: "f9e1" });
  });

  it("forgets a frame's document once a later Snapshot no longer shows it", async () => {
    let snapshot: unknown = FRAMED;
    const { calls, browser } = fixture({
      [ExtensionMethods.snapshot]: () => snapshot,
      [ExtensionMethods.text]: { text: "x", cut: 0 },
    });
    await browser("snapshot");
    snapshot = { ...FRAMED, frames: { f1: "doc-pay-2" } };

    await browser("snapshot\nget text f1e1\nget text f2e1");

    expect(calls.filter((c) => c.method === ExtensionMethods.text).map((c) => c.params.target)).toEqual([
      { kind: "ref", ref: "f1e1", document: "doc-pay-2" },
      { kind: "ref", ref: "f2e1" },
    ]);
  });
});

describe("get value", () => {
  const value = (result: unknown) => fixture({ [ExtensionMethods.value]: result });

  it("returns a textbox's text", async () => {
    const { calls, browser } = value({ kind: "text", text: "Ada Lovelace", cut: 0 });

    expect((await browser("get value e3")).text).toBe("✓ get value e3\nAda Lovelace");
    expect(calls.at(-1)).toEqual({
      method: ExtensionMethods.value,
      params: expect.objectContaining({ tabId: 7, target: { kind: "ref", ref: "e3" } }),
    });
  });

  it("says when a textbox is empty", async () => {
    expect((await value({ kind: "text", text: "", cut: 0 }).browser("get value e4")).text).toBe("✓ get value e4\n(empty)");
  });

  it("says when the value was cut", async () => {
    expect((await value({ kind: "text", text: "ab", cut: 20_000 }).browser("get value e4")).text).toBe(
      "✓ get value e4\nab\n[value cut at 2 characters: 20,000 more not shown]",
    );
  });

  it("returns checked or unchecked for a checkbox or radio", async () => {
    expect((await value({ kind: "checked", checked: true }).browser("get value e11")).text).toBe("✓ get value e11\nchecked");
    expect((await value({ kind: "checked", checked: false }).browser("get value e6")).text).toBe("✓ get value e6\nunchecked");
  });

  it("returns a select's chosen options, one per line", async () => {
    expect((await value({ kind: "options", selected: ["Blue"], cut: 0 }).browser("get value e8")).text).toBe("✓ get value e8\nBlue");
    expect((await value({ kind: "options", selected: ["Red", "Blue"], cut: 0 }).browser("get value e8")).text).toBe(
      "✓ get value e8\nRed\nBlue",
    );
    expect((await value({ kind: "options", selected: [], cut: 0 }).browser("get value e8")).text).toBe(
      "✓ get value e8\n(nothing selected)",
    );
  });

  it("says when chosen options were left out", async () => {
    expect((await value({ kind: "options", selected: ["Red"], cut: 1500 }).browser("get value e8")).text).toBe(
      "✓ get value e8\nRed\n[1,500 more chosen options not shown]",
    );
  });
});

describe("get links", () => {
  const links = (result: unknown) => fixture({ [ExtensionMethods.links]: result });
  const AD = { text: "Data engineer", url: "https://jobs.test/2" };

  it("gives one line per link, and a link with no name as its URL alone", async () => {
    const { calls, browser } = links({ links: [AD, { text: "", url: "https://jobs.test/logo" }], total: 2, leftOut: 0 });

    expect((await browser("get links e3")).text).toBe("✓ get links e3\nData engineer — https://jobs.test/2\nhttps://jobs.test/logo");
    expect(calls.at(-1)).toEqual({
      method: ExtensionMethods.links,
      params: expect.objectContaining({ tabId: 7, target: { kind: "ref", ref: "e3" } }),
    });
  });

  it("says when there are none, and how many were left out", async () => {
    expect((await links({ links: [], total: 0, leftOut: 0 }).browser("get links")).text).toBe("✓ get links\n(no links)");
    expect((await links({ links: [], total: 0, leftOut: 1 }).browser("get links")).text).toBe(
      "✓ get links\n(no links)\n[1 link left out: a script, a jump within the page, not http(s), or a URL that is broken or over 10,000 characters]",
    );
  });

  it("notes what was cut, then the secrets, then what was left out", async () => {
    const secret = { text: "Sign in", url: "https://jobs.test/in?code=[redacted]" };
    const { browser } = links({ links: [AD, secret, secret], total: 1503, leftOut: 1200 });

    expect((await browser("get links")).text.split("\n").slice(4)).toEqual([
      "[links cut at 129 characters: 1,500 more links not shown]",
      "[2 links with a secret in the URL, shown as [redacted]: goto can't open such a URL, but `click` can open the link, in an agent tab]",
      "[1,200 links left out: a script, a jump within the page, not http(s), or a URL that is broken or over 10,000 characters]",
    ]);
  });
});

describe("get's arguments are checked before any step runs", () => {
  it.each([
    ["get value", /get value: missing <target>/],
    ["get url e1", /get url: takes no target/],
    ["get title e1", /get title: takes no target/],
    ["get value e0", /"e0" is not a Ref/],
    ["get links e0", /"e0" is not a Ref/],
    ["get value f0e1", /"f0e1" is not a Ref/],
    ["get count", /get count: missing <target>/],
    ["get text getByRole('buton')", /"buton" is not an ARIA role/],
    ["get count div[", /not a valid CSS selector/],
    ["get text e1 e2", /too many arguments/],
  ])("%s", async (line, message) => {
    const { calls, browser } = fixture();

    const reply = await browser(`status\n${line}`);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/No steps ran\.$/);
    expect(reply.text).toMatch(message);
    expect(calls).toEqual([]);
  });

  it("help get documents get links, get value and get count, and points to help targets", async () => {
    const { browser } = fixture();

    const { text } = await browser("help get");

    expect(text).toContain("Usage: get <what> [<target>]");
    expect(text).toMatch(/get links <target>/);
    expect(text).toMatch(/\[redacted\]/);
    expect(text).toMatch(/get value <target>/);
    expect(text).toMatch(/get count <target>/);
    expect(text).toMatch(/Run `help targets`/);
  });

  it("help targets documents every kind of target in one place", async () => {
    const { browser } = fixture();

    const { text, isError } = await browser("help targets");

    expect(isError).toBe(false);
    for (const kind of ["e12", "getByRole(", "getByLabel(", "getByText(", "getByPlaceholder(", "CSS", "exact: true"]) {
      expect(text).toContain(kind);
    }
    expect(text).toMatch(/e12 is gone; take a new snapshot/);
    expect(text).toMatch(/several/);
  });

  it("the help list names the targets topic", async () => {
    const { browser } = fixture();

    expect((await browser("help")).text).toMatch(/help targets/);
  });
});

describe("locator targets", () => {
  it("sends a locator to the extension as a target", async () => {
    const { calls, browser } = fixture({ [ExtensionMethods.text]: { text: "Go", cut: 0 } });

    const reply = await browser("get text getByRole('button', {name: 'Go', exact: true})");

    expect(reply.text).toBe("✓ get text getByRole('button', {name: 'Go', exact: true})\nGo");
    expect(calls.at(-1)!.params.target).toEqual({ kind: "role", role: "button", name: "Go", exact: true });
  });

  it("sends a CSS selector as a target", async () => {
    const { calls, browser } = fixture({ [ExtensionMethods.value]: { kind: "text", text: "a@b.c", cut: 0 } });

    await browser(`get value 'input[name="email"]'`);

    expect(calls.at(-1)!.params.target).toEqual({ kind: "css", selector: 'input[name="email"]' });
  });

  it("get count returns how many elements match, 0 included", async () => {
    const counts = [3, 0];
    const { calls, browser } = fixture({ [ExtensionMethods.count]: () => ({ count: counts.shift() }) });

    expect((await browser("get count getByRole('button')\nget count .missing")).text).toBe(
      "✓ get count getByRole('button')\n3\n✓ get count .missing\n0",
    );
    expect(calls.map((c) => c.method)).toEqual([ExtensionMethods.count, ExtensionMethods.count]);
    expect(calls[0]!.params).toEqual(expect.objectContaining({ tabId: 7, target: { kind: "role", role: "button" } }));
  });

  it("several matches: the Refs the error lists belong to the Session, so the next step can use one", async () => {
    const { calls, browser } = fixture({
      [ExtensionMethods.text]: (params: { target: { kind: string } }) => {
        if (params.target.kind === "ref") return { text: "Create account", cut: 0 };
        throw new RpcError(ErrorCodes.ambiguousTarget, "getByRole('button') matches 2 elements", { document: "doc-b" });
      },
    });

    const several = await browser("get text getByRole('button')");
    expect(several).toEqual({ isError: true, text: "✗ get text getByRole('button')\ngetByRole('button') matches 2 elements" });

    await browser("get text e13");
    expect(calls.at(-1)!.params.target).toEqual({ kind: "ref", ref: "e13", document: "doc-b" });
  });

  it("several matches across frames: each frame's listed Refs join the Session's, keeping the frames it knew", async () => {
    const { calls, browser } = fixture({
      [ExtensionMethods.snapshot]: { text: "", cut: 0, document: "doc-top", frames: { f1: "doc-pay", f2: "doc-inner" } },
      [ExtensionMethods.text]: (params: { target: { kind: string } }) => {
        if (params.target.kind === "ref") return { text: "x", cut: 0 };
        throw new RpcError(ErrorCodes.ambiguousTarget, "getByRole('button') matches 2 elements", {
          document: "doc-top",
          frames: { f1: "doc-pay-2", f3: "doc-new" },
        });
      },
    });
    await browser("snapshot");

    await browser("get text getByRole('button')");
    await browser("get text f1e1\nget text f2e1\nget text f3e1\nget text e1");

    expect(calls.filter((c) => c.params.target && (c.params.target as { kind: string }).kind === "ref").map((c) => c.params.target)).toEqual([
      { kind: "ref", ref: "f1e1", document: "doc-pay-2" },
      { kind: "ref", ref: "f2e1", document: "doc-inner" },
      { kind: "ref", ref: "f3e1", document: "doc-new" },
      { kind: "ref", ref: "e1", document: "doc-top" },
    ]);
  });
});

describe("snapshot with a scope target", () => {
  const FULL = {
    text: '- button "Go" [ref=e1]\n- iframe "Pay":\n  - textbox "Card" [ref=f1e1]\n  - iframe:\n    - button "Pay" [ref=f2e1]',
    cut: 0,
    document: "doc-top",
    frames: { f1: "doc-pay", f2: "doc-inner" },
  };

  it("sends the target, a Ref with its frame's document, and the depth", async () => {
    const { calls, browser } = fixture({ [ExtensionMethods.snapshot]: () => FULL });

    await browser("snapshot\nsnapshot f1e1 -i --depth 2\nsnapshot getByRole('form')");

    expect(calls.slice(1).map((c) => c.params)).toEqual([
      expect.objectContaining({ tabId: 7, interactive: true, depth: 2, target: { kind: "ref", ref: "f1e1", document: "doc-pay" } }),
      expect.objectContaining({ tabId: 7, interactive: false, target: { kind: "role", role: "form" } }),
    ]);
  });

  it("keeps the Refs the Session has from the rest of the page, and adds the frames it showed", async () => {
    let snapshot: unknown = FULL;
    const { calls, browser } = fixture({
      [ExtensionMethods.snapshot]: () => snapshot,
      [ExtensionMethods.text]: { text: "x", cut: 0 },
    });
    await browser("snapshot");
    // The Pay frame reloaded; a scoped Snapshot of it shows its new document only.
    snapshot = { text: '- iframe "Pay":\n  - textbox "Card" [ref=f1e1]', cut: 0, document: "doc-top", frames: { f1: "doc-pay-2" } };

    const reply = await browser("snapshot \"iframe[title='Pay']\"\nget text e1\nget text f1e1\nget text f2e1");

    expect(reply.isError).toBe(false);
    expect(calls.filter((c) => c.method === ExtensionMethods.text).map((c) => c.params.target)).toEqual([
      { kind: "ref", ref: "e1", document: "doc-top" },
      { kind: "ref", ref: "f1e1", document: "doc-pay-2" },
      { kind: "ref", ref: "f2e1", document: "doc-inner" },
    ]);
  });

  it("says when the target is hidden, and rejects a malformed target before any step runs", async () => {
    const { calls, browser } = fixture({ [ExtensionMethods.snapshot]: { text: "", cut: 0, document: "doc-top", frames: {} } });

    expect(await browser("snapshot e3")).toEqual({ isError: false, text: "✓ snapshot e3\n(e3 is hidden)" });
    const malformed = await browser("snapshot e0");
    expect(malformed.isError).toBe(true);
    expect(malformed.text).toContain('snapshot: "e0" is not a Ref');
    expect(calls).toHaveLength(1);
  });
});
