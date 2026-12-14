import { ExtensionMethods, type ConsoleResult, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

/** A Session on tab 7 whose fake extension answers `page.console` with `answer`; every call's params are recorded. */
function fixture(answer: ConsoleResult) {
  const calls: Record<string, unknown>[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      if (method !== ExtensionMethods.console) throw new Error(`unexpected ${method}`);
      calls.push(params);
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

const list = (entries: Extract<ConsoleResult, { kind: "list" }>["entries"], more: Partial<Extract<ConsoleResult, { kind: "list" }>> = {}): ConsoleResult => ({
  kind: "list",
  entries,
  matched: entries.length,
  dropped: 0,
  hidden: 0,
  ...more,
});

describe("console", () => {
  it("lists each message with its level, text and source, newest last", async () => {
    const { calls, browser } = fixture(
      list([
        { level: "log", text: "hello", source: "http://qbf.test/app.js:3:9" },
        { level: "warn", text: "two\nlines" },
        { level: "error", text: "Uncaught TypeError: x is undefined", source: "http://qbf.test/app.js:7:1" },
      ]),
    );

    expect(await browser("console")).toEqual({
      text: [
        "✓ console",
        "[log] hello (http://qbf.test/app.js:3:9)",
        "[warn] two\\nlines",
        "[error] Uncaught TypeError: x is undefined (http://qbf.test/app.js:7:1)",
      ].join("\n"),
      isError: false,
    });
    expect(calls).toEqual([{ session: expect.anything(), tabId: 7 }]);
  });

  it("passes --errors and --clear on, and refuses both at once", async () => {
    const { calls, browser } = fixture(list([]));
    expect((await browser("console --errors")).text).toBe("✓ console --errors\nno errors on this page");
    expect(calls[0]).toMatchObject({ tabId: 7, errors: true });

    const cleared = fixture({ kind: "cleared", cleared: 3 });
    expect((await cleared.browser("console --clear")).text).toBe("✓ console --clear\ncleared 3 console messages.");
    expect(cleared.calls[0]).toMatchObject({ tabId: 7, clear: true });

    const both = await browser("console --errors --clear");
    expect(both.isError).toBe(true);
    expect(both.text).toMatch(/console: --errors and --clear don't go together/);
  });

  it("says when there are none", async () => {
    const { browser } = fixture(list([]));
    expect((await browser("console")).text).toBe("✓ console\nno console messages on this page yet");
  });

  it("says how many were left out, before the list so the newest stays last", async () => {
    const { browser } = fixture(list([{ level: "log", text: "newest" }], { matched: 150, dropped: 20, hidden: 2 }));
    expect((await browser("console")).text).toBe(
      [
        "✓ console",
        "[149 older messages not shown: only the newest 1 listed. Use --errors to see errors only]",
        "[20 older messages of this page were let go: at most the newest 1,000 are kept]",
        "[2 messages from frames of other Sites not shown: they need those Sites' own Read consent]",
        "[log] newest",
      ].join("\n"),
    );
  });

  it("keeps the newest messages within the output cap, and counts those it leaves out", async () => {
    const entries = Array.from({ length: 100 }, (_, i) => ({ level: "log" as const, text: `${i} ${"x".repeat(990)}` }));
    const { browser } = fixture(list(entries));
    const { text } = await browser("console");
    expect(text.length).toBeLessThan(25_000);
    expect(text).toMatch(/^✓ console\n\[\d+ older messages not shown: only the newest \d+ listed\./);
    expect(text.split("\n").at(-1)).toMatch(/^\[log\] 99 x+$/);
    expect(text).not.toMatch(/cut at/);
  });
});

describe("help console", () => {
  it("documents the flags, the caps and where it works", async () => {
    const { browser } = fixture(list([]));
    const help = (await browser("help console")).text;
    expect(help).toMatch(/console \[--errors\] \[--clear\]/);
    expect(help).toMatch(/--errors\s+only errors/);
    expect(help).toMatch(/newest 1,000 are kept/);
    expect(help).toMatch(/Works in agent tabs only/);
    expect(help).toMatch(/Needs the user's Read consent/);
  });
});
