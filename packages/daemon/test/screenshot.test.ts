import { ExtensionMethods, type RpcPeer, type ScreenshotResult } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

/** A Session on tab 7 with a fake extension that answers `page.screenshot` with `answer`, recording every call. */
function fixture(answer: Partial<ScreenshotResult> = {}) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      return { data: "QUJD", mimeType: "image/png", width: 800, height: 600, asked: { width: 800, height: 600 }, scale: 1, ...answer };
    },
  } as unknown as RpcPeer;
  const session = new Session("Test App");
  session.currentTab = 7;
  const engine = { extension: () => extension, extensionPort: 1234, session };
  const call = (text: string) => callTool(engine, BROWSER_TOOL.name, { commands: text });
  return { calls, call };
}

describe("screenshot", () => {
  it.each([
    ["screenshot", {}],
    ["screenshot --full", { full: true }],
    ["screenshot #logo", { target: { kind: "css", selector: "#logo" } }],
  ])("reads `%s` as the page call it means", async (line, params) => {
    const { calls, call } = fixture();
    expect((await call(line)).isError).toBeUndefined();
    expect(calls).toEqual([{ method: ExtensionMethods.screenshot, params: { session: expect.anything(), tabId: 7, ...params } }]);
  });

  it("sends the image after a line that says what it shows", async () => {
    const { call } = fixture();
    const reply = await call("screenshot");
    expect(reply.content).toEqual([
      { type: "text", text: "✓ screenshot\nimage of the visible part of the tab: 800×600 px, PNG" },
      { type: "image", data: "QUJD", mimeType: "image/png" },
    ]);
  });

  it("says how a large page was scaled, cut and sent as JPEG to fit the cap", async () => {
    const { call } = fixture({
      mimeType: "image/jpeg",
      width: 640,
      height: 4_000,
      scale: 0.5,
      asked: { width: 1_280, height: 20_000 },
      cutAt: 8_000,
    });
    const reply = await call("screenshot --full");
    expect(reply.content[0].text).toBe(
      "✓ screenshot --full\n" +
        "image of the whole page: 640×4,000 px, JPEG\n" +
        "[cut to fit the size cap: shows the top 8,000 of 20,000 px. Scroll down and take a screenshot, or take one of an element, to see the rest]\n" +
        "[scaled to 50% to fit the size cap: the page is 1,280×20,000 px]",
    );
  });

  it.each([
    ["screenshot e5 --full", /--full takes no target/],
    ["screenshot e5 e6", /too many arguments/],
  ])("rejects `%s`", async (line, error) => {
    const { calls, call } = fixture();
    const reply = await call(line);
    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toMatch(error);
    expect(calls).toEqual([]);
  });
});
