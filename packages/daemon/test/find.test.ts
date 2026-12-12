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

const FOUND = { lines: ['- button "Sign in" [ref=e7]', "- paragraph [ref=e9]: Please sign in."], total: 2, document: "doc-a" };

describe("find", () => {
  it("asks the page for the text and returns one outline line per match", async () => {
    const { calls, browser } = fixture({ [ExtensionMethods.find]: FOUND });

    const reply = await browser('find "Sign in"');

    expect(reply).toEqual({
      isError: false,
      text: '✓ find "Sign in"\n- button "Sign in" [ref=e7]\n- paragraph [ref=e9]: Please sign in.',
    });
    expect(calls).toEqual([
      { method: ExtensionMethods.find, params: expect.objectContaining({ tabId: 7, query: "Sign in" }) },
    ]);
  });

  it("gives the Session the Refs it found in frames, so the next step can use them", async () => {
    const { calls, browser } = fixture({
      [ExtensionMethods.find]: { lines: ['- textbox "Coupon" [ref=f2e1]: "SAVE10"'], total: 1, document: "doc-top", frames: { f2: "doc-inner" } },
      [ExtensionMethods.value]: { kind: "text", text: "SAVE10", cut: 0 },
    });

    const reply = await browser("find coupon\nget value f2e1");

    expect(reply.isError).toBe(false);
    expect(calls.at(-1)!.params.target).toEqual({ kind: "ref", ref: "f2e1", document: "doc-inner" });
  });

  it("joins unquoted words into one text", async () => {
    const { calls, browser } = fixture({ [ExtensionMethods.find]: FOUND });

    await browser("find sign in");

    expect(calls[0]!.params.query).toBe("sign in");
  });

  it("says nothing was found, and the call goes on", async () => {
    const { browser } = fixture({
      [ExtensionMethods.find]: { lines: [], total: 0, document: "doc-a" },
      [ExtensionMethods.tabInfo]: { tabId: 7, url: "https://qbf.test/", title: "Home" },
    });

    expect(await browser('find "nope"\nget title')).toEqual({
      isError: false,
      text: '✓ find nope\nnothing found\n✓ get title\nHome',
    });
  });

  it("says how many matches were left out", async () => {
    const { browser } = fixture({ [ExtensionMethods.find]: { lines: ['- button "Go" [ref=e1]'], total: 151, document: "d" } });

    expect((await browser("find go")).text).toBe(
      '✓ find go\n- button "Go" [ref=e1]\n[151 matches: 150 more not shown. Find a longer text to see fewer]',
    );
  });

  it("gives Refs that later steps can use, in the document find read", async () => {
    const { calls, browser } = fixture({
      [ExtensionMethods.find]: FOUND,
      [ExtensionMethods.text]: { text: "Please sign in.", cut: 0 },
    });

    const reply = await browser('find "sign in"\nget text e9');

    expect(reply.text).toMatch(/\n✓ get text e9\nPlease sign in\.$/);
    expect(calls.at(-1)!.params.target).toEqual({ kind: "ref", ref: "e9", document: "doc-a" });
  });

  it("passes on the extension's no-consent error", async () => {
    const { browser } = fixture({
      [ExtensionMethods.find]: () => {
        throw new RpcError(ErrorCodes.noConsent, "no Read consent for qbf.test.");
      },
    });

    expect(await browser("find go")).toEqual({ isError: true, text: "✗ find go\nno Read consent for qbf.test." });
  });

  it.each([
    ["find", /find: missing <text>/],
    ['find "   "', /find: give some text to look for/],
    [`find "${"x".repeat(1001)}"`, /find: the text is longer than 1,000 characters/],
  ])("rejects %s before any step runs", async (line, message) => {
    const { calls, browser } = fixture();

    const reply = await browser(`get title\n${line}`);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(message);
    expect(calls).toEqual([]);
  });

  it("is documented in help", async () => {
    const { browser } = fixture();

    const list = await browser("help");
    expect(list.text).toMatch(/\n {2}find +\S/);
    const help = await browser("help find");
    expect(help.text).toMatch(/Usage: find <text>\.\.\./);
    expect(help.text).toMatch(/innermost/);
    expect(help.text).toMatch(/Read consent/);
  });
});
