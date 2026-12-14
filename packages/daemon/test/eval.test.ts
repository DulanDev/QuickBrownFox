import { ErrorCodes, ExtensionMethods, RpcError, type EvalResult, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

/** A Session on tab 7, whose extension answers `page.eval` with `answer`, or fails with it if it is an error. */
function fixture(answer: EvalResult | Error = { json: "null" }) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as RpcPeer;
  const session = new Session("Test App");
  session.currentTab = 7;
  const browser = async (text: string) => {
    const reply = await callTool({ extension: () => extension, extensionPort: 1, session }, BROWSER_TOOL.name, { commands: text });
    return { text: reply.content.map((c) => c.text).join(""), isError: reply.isError === true };
  };
  return { calls, browser };
}

describe("eval", () => {
  it("runs the script in the current tab and shows its result as JSON", async () => {
    const { calls, browser } = fixture({ json: '"Fixture page"' });

    const reply = await browser('eval "document.title"');

    expect(reply).toEqual({ text: '✓ eval document.title\n"Fixture page"', isError: false });
    expect(calls).toEqual([{ method: ExtensionMethods.evaluate, params: expect.objectContaining({ tabId: 7, script: "document.title" }) }]);
  });

  it("says what a result JSON can't hold is", async () => {
    const { browser } = fixture({ described: "a function" });

    expect((await browser('eval "() => 1"')).text).toBe('✓ eval "() => 1"\n[not JSON: a function]');
  });

  it("says when the result was cut", async () => {
    const { browser } = fixture({ json: `"${"a".repeat(10)}`, cutFrom: 25_000 });

    expect((await browser('eval "x"')).text).toMatch(/\[result cut at 11 of 25,000 characters\]$/);
  });

  it("fails the step with the error the script threw", async () => {
    const { browser } = fixture(new RpcError(ErrorCodes.scriptError, "the script threw ReferenceError: nope is not defined"));

    const reply = await browser('eval "nope()"\nget title');

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/✗ step 1 of 2 failed: eval nope\(\)\nthe script threw ReferenceError: nope is not defined/);
  });

  it("refuses a script too long, before any step runs", async () => {
    const { calls, browser } = fixture();

    expect((await browser(`eval "${"1".repeat(100_001)}"`)).text).toMatch(/eval: the script is longer than 100,000 characters/);
    expect(calls).toEqual([]);
  });

  it("documents in its help that it is off until the user turns it on, and what it needs", async () => {
    const { browser } = fixture();

    const help = (await browser("help eval")).text;
    expect(help).toMatch(/off until the user turns it on/);
    expect(help).toMatch(/Interact consent/);
    expect(help).toMatch(/agent tabs/);
    expect((await browser("help")).text).toMatch(/eval/);
  });
});
