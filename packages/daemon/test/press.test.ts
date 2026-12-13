import { ExtensionMethods, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

function fixture() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      return { opened: [] };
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

describe("press", () => {
  it("presses a key on the focused element, or on a target", async () => {
    const { calls, browser } = fixture();

    const reply = await browser("press Enter\npress #name Shift+Tab");

    expect(reply).toEqual({ text: "✓ press Enter\n✓ press #name Shift+Tab", isError: false });
    expect(calls).toEqual([
      { method: ExtensionMethods.press, params: expect.objectContaining({ tabId: 7, key: "Enter" }) },
      { method: ExtensionMethods.press, params: expect.objectContaining({ tabId: 7, key: "Shift+Tab", target: { kind: "css", selector: "#name" } }) },
    ]);
    expect(calls[0]!.params).not.toHaveProperty("target");
  });

  it("fails on an unknown key before any step runs", async () => {
    const { calls, browser } = fixture();

    const reply = await browser("press Enter\npress Control+Foo");

    expect(reply).toEqual({
      text: '✗ line 2 of 2 is malformed: press\npress: unknown key "Control+Foo". Run `help press` for the key names.\nNo steps ran.',
      isError: true,
    });
    expect(calls).toEqual([]);
  });

  it("lists the key names in its help", async () => {
    const { browser } = fixture();
    expect((await browser("help press")).text).toMatch(/Keys: Enter, Tab, Escape, Backspace[\s\S]*Shift\+Tab, Control\+a/);
  });
});
