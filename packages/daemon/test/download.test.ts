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

const SAVED = { url: "http://qbf.test/files/report.csv", path: "/downloads/report.csv", bytes: 1234, mime: "text/csv" };

describe("download", () => {
  it.each([
    ["download http://qbf.test/files/report.csv", { url: "http://qbf.test/files/report.csv" }],
    ["download HTTPS://qbf.test/a.pdf --timeout 5000", { url: "HTTPS://qbf.test/a.pdf", timeoutMs: 5000 }],
    ["download e4", { target: { kind: "ref", ref: "e4" } }],
    ["download getByRole('link', {name: 'Report'})", { target: { kind: "role", role: "link", name: "Report" } }],
    ["download a.report", { target: { kind: "css", selector: "a.report" } }],
  ])("reads `%s` as the call it means", async (line, params) => {
    const { calls, browser } = fixture({ [ExtensionMethods.download]: SAVED });
    expect((await browser(line)).isError).toBe(false);
    expect(calls).toEqual([{ method: ExtensionMethods.download, params: { session: expect.anything(), tabId: 7, ...params } }]);
  });

  it("reports where the file went, its size and type, and where it came from", async () => {
    const { browser } = fixture({ [ExtensionMethods.download]: SAVED });
    expect(await browser("download e4")).toEqual({
      isError: false,
      text: "✓ download e4\nsaved /downloads/report.csv: 1,234 bytes, text/csv, from http://qbf.test/files/report.csv",
    });
  });

  it("leaves out a type the server did not give", async () => {
    const { browser } = fixture({ [ExtensionMethods.download]: { ...SAVED, mime: undefined, bytes: 1 } });
    expect((await browser("download e4")).text).toBe("✓ download e4\nsaved /downloads/report.csv: 1 byte, from http://qbf.test/files/report.csv");
  });

  it.each([
    ["download", /missing <url\|target>/],
    ["download e4 --timeout 0", /--timeout takes 1 to 100,000 ms/],
    ["download e4 --timeout 100001", /--timeout takes 1 to 100,000 ms/],
    ["download e4 --timeout soon", /--timeout takes 1 to 100,000 ms/],
    ["download e0", /"e0" is not a Ref/],
    ["download ftp://qbf.test/a", /only http:\/\/ and https:\/\/ URLs/],
    ["download file:///etc/passwd", /only http:\/\/ and https:\/\/ URLs/],
  ])("refuses `%s` before any step runs", async (line, message) => {
    const { calls, browser } = fixture();
    const reply = await browser(line);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(message);
    expect(calls).toEqual([]);
  });

  it("needs a current tab, as the agent tab it downloads from", async () => {
    const session = new Session("Test App");
    const engine = { extension: () => undefined, extensionPort: 1, session };
    const reply = await callTool(engine, BROWSER_TOOL.name, { commands: "download http://qbf.test/a" });
    expect(reply.isError).toBe(true);
    expect(reply.content.map((c) => c.text).join("")).toMatch(/no tab yet\. Run `goto <url>` first/);
  });

  it("is documented by `help download`", async () => {
    const { browser } = fixture();
    const { text } = await browser("help download");
    expect(text).toMatch(/^✓ help download\nUsage: download <url\|target> \[--timeout <ms>\]/);
    expect(text).toMatch(/never replaces/);
    expect(text).toMatch(/Interact consent/);
  });
});
