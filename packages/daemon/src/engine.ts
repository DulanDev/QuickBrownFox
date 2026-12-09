/**
 * The command engine: turns `browser` tool calls into extension RPC calls
 * and formats what comes back. For now it knows one command, `status`.
 */
import {
  ExtensionMethods,
  RpcError,
  type PingResult,
  type RpcPeer,
} from "@quickbrownfox/protocol";

export const BROWSER_TOOL = {
  name: "browser",
  description:
    "Read and interact with pages in the user's Firefox. Pass a command line, such as `status`.",
  inputSchema: {
    type: "object",
    properties: {
      commands: { type: "string", description: "The command to run, e.g. `status`." },
    },
    required: ["commands"],
  },
} as const;

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export interface EngineContext {
  /** The connected extension, if any. */
  extension(): RpcPeer | undefined;
  extensionPort: number;
}

export async function callTool(
  context: EngineContext,
  name: string,
  args: Record<string, unknown> | undefined,
): Promise<ToolResult> {
  if (name !== BROWSER_TOOL.name) return fail(`unknown tool ${name}`);
  const commands = typeof args?.commands === "string" ? args.commands.trim() : "";
  if (!commands) return fail("no command given. Pass `commands`, e.g. `status`.");
  // Several lines in one call come with multi-step support; refuse rather than drop lines.
  if (commands.includes("\n")) return fail("send one command per call for now.");
  const [command] = commands.split(/\s+/);
  try {
    switch (command) {
      case "status":
        return ok(await status(context));
      default:
        return fail(`unknown command "${command}"`);
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

async function status(context: EngineContext): Promise<string> {
  const extension = context.extension();
  if (!extension) throw notConnected(context);
  try {
    const info = await extension.call<PingResult>(ExtensionMethods.ping);
    return `extension connected (QuickBrownFox ${info.extensionVersion}, browser ${info.browserVersion})`;
  } catch (error) {
    if (error instanceof RpcError && error.code === "NOT_CONNECTED") throw notConnected(context);
    throw error;
  }
}

function notConnected(context: EngineContext): Error {
  return new Error(
    "extension not connected. Ask the user to open Firefox with the QuickBrownFox add-on " +
      `installed and enabled. It connects to the Daemon on port ${context.extensionPort}.`,
  );
}

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
