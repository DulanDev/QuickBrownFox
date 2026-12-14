import { ExtensionMethods, type DialogReport, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

/** A Session on tab 7, whose extension answers each method with `answers[method]`. */
function fixture(answers: Record<string, unknown> = {}) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      return answers[method] ?? { opened: [] };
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

describe("dialog", () => {
  it("queues an answer for the next dialog in the current tab, never echoing a prompt's text", async () => {
    const { calls, browser } = fixture();

    const reply = await browser('dialog accept\ndialog accept "Ada Lovelace"\ndialog dismiss');

    expect(reply.isError).toBe(false);
    expect(reply.text).toBe(
      "✓ dialog accept\nthe next dialog in tab 7 will be accepted.\n" +
        "✓ dialog accept\nthe next dialog in tab 7 will be accepted, a prompt with the given text.\n" +
        "✓ dialog dismiss\nthe next dialog in tab 7 will be dismissed.",
    );
    expect(reply.text).not.toContain("Ada");
    expect(calls).toEqual([
      { method: ExtensionMethods.dialog, params: expect.objectContaining({ tabId: 7, accept: true }) },
      { method: ExtensionMethods.dialog, params: expect.objectContaining({ tabId: 7, accept: true, text: "Ada Lovelace" }) },
      { method: ExtensionMethods.dialog, params: expect.objectContaining({ tabId: 7, accept: false }) },
    ]);
    expect(calls[0]!.params).not.toHaveProperty("text");
  });

  it("refuses an unknown answer, and text for dismiss, before any step runs", async () => {
    const { calls, browser } = fixture();

    expect((await browser("dialog maybe")).text).toMatch(/dialog: unknown answer "maybe", expected accept or dismiss/);
    expect((await browser('dialog dismiss "x"')).text).toMatch(/dialog dismiss: takes no text/);
    expect(calls).toEqual([]);
  });

  it("documents the defaults in its help, and the actions mention dialogs", async () => {
    const { browser } = fixture();

    expect((await browser("help dialog")).text).toMatch(/an alert is\s+accepted, and a confirm or prompt dismissed/);
    expect((await browser("help click")).text).toMatch(/dialog: confirm/);
  });

  it("reports the dialogs an action set off, without a prompt's answer", async () => {
    const dialogs: DialogReport[] = [
      { kind: "alert", message: "Saved!", answer: "accepted", queued: false },
      { kind: "confirm", message: "Delete it?\nThis can't be undone.", answer: "dismissed", queued: false },
      { kind: "prompt", message: "Your name?", answer: "accepted", queued: true },
      { kind: "alert", site: "other.test", answer: "accepted", queued: false },
    ];
    const { browser } = fixture({ [ExtensionMethods.click]: { opened: [], dialogs } });

    const reply = await browser("click #save");

    expect(reply.text).toBe(
      "✓ click #save\n" +
        'dialog: alert "Saved!" — accepted\n' +
        'dialog: confirm "Delete it?\\nThis can\'t be undone." — dismissed, by default. Queue `dialog accept` before the step to accept it.\n' +
        'dialog: prompt "Your name?" — accepted, as queued\n' +
        "dialog: alert on other.test, whose text QuickBrownFox may not show — accepted",
    );
  });

  it("reports a dialog a page opened while it loaded", async () => {
    const { browser } = fixture({
      [ExtensionMethods.navigate]: {
        tabId: 7,
        url: "http://qbf.test/",
        title: "Home",
        dialogs: [{ kind: "alert", message: "Welcome", answer: "accepted", queued: false }],
      },
    });

    const reply = await browser("goto http://qbf.test/");

    expect(reply.text).toBe('✓ goto http://qbf.test/\nHome\nhttp://qbf.test/\ndialog: alert "Welcome" — accepted');
  });
});
