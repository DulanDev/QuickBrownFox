import { ErrorCodes, ExtensionMethods, RpcError, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { COMMANDS, type CommandSpec } from "../src/commands.ts";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

/** Text an agent types: it must never show in any output. */
const TYPED = "Hunter Two 42";

/**
 * A Session on tab 7 whose fake extension fails every call with an error that
 * repeats whatever the call carried, as a careless primitive might.
 */
function echoingExtension() {
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      if (method === ExtensionMethods.snapshot) return { text: "", cut: 0, document: "doc-a", frames: {} };
      throw new RpcError(ErrorCodes.wrongElement, `cannot do it with ${JSON.stringify(params)}`);
    },
  } as unknown as RpcPeer;
  const session = new Session("Test App");
  session.currentTab = 7;
  const engine = { extension: () => extension, extensionPort: 1234, session };
  return async (text: string) => {
    const reply = await callTool(engine, BROWSER_TOOL.name, { commands: text });
    return reply.content.map((c) => c.text).join("");
  };
}

/** The commands that take typed text: those with an argument or flag marked secret. */
const typing = [...COMMANDS.values()].filter((c) => [...(c.args ?? []), ...(c.flags ?? [])].some((part) => part.secret));

/** A valid plain value for each argument, by its name: a key for any other. */
const PLAIN_ARGS: Record<string, string> = { target: "e1", answer: "accept" };

/** A line for the command with TYPED in every secret part, and a plain value elsewhere. */
function lineFor(command: CommandSpec): string {
  const args = (command.args ?? []).filter((a) => a.required || a.secret).map((a) => (a.secret ? `"${TYPED}"` : (PLAIN_ARGS[a.name] ?? "Enter")));
  const flags = (command.flags ?? []).map((f) => (f.value === undefined ? `--${f.name}` : `--${f.name} ${f.secret ? `"${TYPED}"` : "1"}`));
  return [command.name, ...args, ...flags].join(" ");
}

describe("typed text", () => {
  it("is taken by fill", () => {
    expect(typing.map((c) => c.name)).toContain("fill");
  });

  it.each(typing.map((c) => [c.name, c] as const))("never shows in %s's output, even when the extension's error repeats it", async (_, command) => {
    const browser = echoingExtension();

    const failed = await browser(`snapshot\n${lineFor(command)}`);
    const malformed = await browser(`${lineFor(command)} extra words`);

    expect(failed).toMatch(new RegExp(`✗ step 2 of 2 failed: ${command.name} `));
    expect(failed).not.toContain(TYPED);
    expect(malformed).not.toContain(TYPED);
  });

  it("is left out of the step line", async () => {
    const extension = { call: async () => ({ opened: [] }) } as unknown as RpcPeer;
    const session = new Session("Test App");
    session.currentTab = 7;
    const reply = await callTool({ extension: () => extension, extensionPort: 1, session }, BROWSER_TOOL.name, {
      commands: `fill e5 "${TYPED}"\nfill e5 "${TYPED}" --submit`,
    });
    expect(reply.content[0]!.text).toBe("✓ fill e5\n✓ fill e5 --submit");
  });

  it("shows as *** in a URL a form sent with GET", async () => {
    const url = `http://qbf.test/search?q=${new URLSearchParams({ q: TYPED }).toString().slice(2)}&n=${encodeURIComponent(TYPED)}`;
    const extension = { call: async () => ({ navigation: { state: "loaded", url }, opened: [] }) } as unknown as RpcPeer;
    const session = new Session("Test App");
    session.currentTab = 7;
    const reply = await callTool({ extension: () => extension, extensionPort: 1, session }, BROWSER_TOOL.name, {
      commands: `fill e5 "${TYPED}" --submit`,
    });
    expect(reply.content[0]!.text).toBe("✓ fill e5 --submit\nnavigated to http://qbf.test/search?q=***&n=***");
  });

  it("is left out of an error that repeats it escaped, as JSON does", async () => {
    const browser = echoingExtension();
    const reply = await browser('fill e5 "say \\"hi\\" from C:\\\\tmp"');
    expect(reply).toMatch(/"text":"\*\*\*"/);
  });

  it.each(typing.map((c) => [c.name] as const))("is said never to be echoed in help %s", async (name) => {
    const reply = await callTool({ extension: () => undefined, extensionPort: 1, session: new Session("Test App") }, BROWSER_TOOL.name, { commands: `help ${name}` });
    expect(reply.content[0]!.text).toMatch(/The text is never echoed/);
  });
});
