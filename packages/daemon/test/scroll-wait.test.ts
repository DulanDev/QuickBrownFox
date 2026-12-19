import { ExtensionMethods, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

interface Call {
  method: string;
  params: Record<string, unknown>;
}

/** A Session on tab 7 with a fake extension that answers each method with `answers[method]`, recording every call. */
function fixture(answers: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      return answers[method];
    },
  } as unknown as RpcPeer;
  const session = new Session("Test App");
  session.currentTab = 7;
  const engine = { extension: () => extension, extensionPort: 1234, session };
  const browser = async (text: string) => {
    const reply = await callTool(engine, BROWSER_TOOL.name, { commands: text });
    return { text: reply.content.map((c) => c.text).join(""), isError: reply.isError === true };
  };
  return { calls, browser };
}

const MOVED = { kind: "moved", moved: 720, top: 1440, max: 3600 };

describe("scroll", () => {
  it.each([
    ["scroll down", { direction: "down" }],
    ["scroll up 300", { direction: "up", pixels: 300 }],
    ["scroll #list", { target: { kind: "css", selector: "#list" } }],
    ["scroll #list down", { target: { kind: "css", selector: "#list" }, direction: "down" }],
    ["scroll #list up 50", { target: { kind: "css", selector: "#list" }, direction: "up", pixels: 50 }],
  ])("reads `%s` as the page call it means", async (line, params) => {
    const { calls, browser } = fixture({ [ExtensionMethods.scroll]: MOVED });
    expect((await browser(line)).isError).toBe(false);
    expect(calls).toEqual([{ method: ExtensionMethods.scroll, params: { session: expect.anything(), tabId: 7, ...params } }]);
  });

  it.each([
    ["scroll", /missing <down\|up\|target>/],
    ["scroll down 0", /"0" is not a number of pixels/],
    ["scroll down lots", /"lots" is not a number of pixels/],
    ["scroll #list 300", /give a direction, down or up, before the pixels/],
    ["scroll down 5 6", /too many arguments/],
  ])("refuses `%s` before any step runs", async (line, message) => {
    const { calls, browser } = fixture();
    const reply = await browser(line);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(message);
    expect(calls).toEqual([]);
  });

  it.each([
    ["scroll down", MOVED, "moved down 720 px: at 1,440 of 3,600 px."],
    ["scroll down", { kind: "moved", moved: 400, top: 3600, max: 3600 }, "moved down 400 px: at 3,600 of 3,600 px, the bottom."],
    ["scroll up", { kind: "moved", moved: 0, top: 0, max: 3600 }, "already at the top: 3,600 px in all."],
    ["scroll down", { kind: "moved", moved: 0, top: 3600, max: 3600 }, "already at the bottom: 3,600 px in all."],
    ["scroll down", { kind: "moved", moved: 0, top: 0, max: 0 }, "nothing to scroll: it all fits in view."],
    ["scroll down", { kind: "moved", moved: 0, top: 100, max: 800 }, "didn't move: the page held it at 100 of 800 px."],
  ])("says where `%s` left the page", async (line, result, output) => {
    const { browser } = fixture({ [ExtensionMethods.scroll]: result });
    expect(await browser(line)).toEqual({ isError: false, text: `✓ ${line}\n${output}` });
  });

  it("says nothing more after scrolling an element into view", async () => {
    const { browser } = fixture({ [ExtensionMethods.scroll]: { kind: "into-view" } });
    expect(await browser("scroll #list")).toEqual({ isError: false, text: "✓ scroll #list" });
  });
});

describe("wait", () => {
  it.each([
    ["wait 500", { ms: 500 }],
    ['wait --text "Item 40"', { tabId: 7, text: "Item 40" }],
    ["wait #done --timeout 2000", { tabId: 7, target: { kind: "css", selector: "#done" }, timeoutMs: 2000 }],
  ])("reads `%s` as the page call it means", async (line, params) => {
    const { calls, browser } = fixture({ [ExtensionMethods.wait]: { waitedMs: 1234 } });
    expect((await browser(line)).isError).toBe(false);
    expect(calls).toEqual([{ method: ExtensionMethods.wait, params: { session: expect.anything(), ...params } }]);
  });

  it("says how long text or an element took to show, and nothing after a plain time", async () => {
    const { browser } = fixture({ [ExtensionMethods.wait]: { waitedMs: 1234 } });
    expect(await browser('wait --text "Saved"\nwait 10')).toEqual({ isError: false, text: '✓ wait --text Saved\nshowed after 1.2 s\n✓ wait 10' });
  });

  it.each([
    ["wait", /give a time in milliseconds, a target, or --text, and only one/],
    ['wait #a --text "b"', /and only one/],
    ["wait 20001", /at most 20,000 ms/],
    ["wait 500 --timeout 100", /--timeout is for waiting on text or an element/],
    ["wait #a --timeout 99999", /--timeout takes 0 to 20,000 ms/],
    ['wait --text "  "', /--text takes some text/],
  ])("refuses `%s` before any step runs", async (line, message) => {
    const { calls, browser } = fixture();
    const reply = await browser(line);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(message);
    expect(calls).toEqual([]);
  });
});

describe("help", () => {
  it.each(["scroll", "wait"])("help %s says background tabs load lazy content slowly", async (name) => {
    const { browser } = fixture();
    const reply = await browser(`help ${name}`);
    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/background tabs/);
    expect(reply.text).toMatch(/scroll down/);
  });
});
