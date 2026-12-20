/**
 * The thin forwarder that each App runs as `npx @dulanh/quickbrownfox`. It speaks MCP
 * over stdio, makes sure a Daemon is running, and forwards `tools/list` and
 * `tools/call` to it. It holds no state of its own.
 */
import {
  DAEMON_METHOD_TIMEOUTS,
  DaemonMethods,
  MAX_EXTENSION_PORT,
  MIN_EXTENSION_PORT,
  namePorts,
  type RpcPeer,
} from "@quickbrownfox/protocol";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, InitializeRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { APP_HEADER, encodeAppName } from "./app-header.ts";
import { RUN_DOCTOR } from "./advice.ts";
import { daemonLogPath, extensionPorts, readDaemonInfo, removeDaemonInfo, type DaemonInfo } from "./home.ts";
import { peerOver } from "./link.ts";
import { isDaemonUp, openSocket } from "./running-daemon.ts";
import { spawnDaemon, stopDaemon, waitForDaemon, waitForExit } from "./start-daemon.ts";
import { isNewer, VERSION } from "./version.ts";

export async function runForwarder(): Promise<void> {
  // Start the Daemon before answering the App, so it is ready for the first call.
  let info: DaemonInfo;
  try {
    info = await ensureDaemon();
  } catch (error) {
    return refuseApp(error as Error);
  }
  let link: Promise<RpcPeer> | undefined;

  const server = new Server(
    { name: "quickbrownfox", version: VERSION },
    { capabilities: { tools: {} } },
  );

  // The link to the Daemon, opened on first use and dropped when its socket closes.
  // A call is never retried: the Daemon may already have run it.
  const daemon = (): Promise<RpcPeer> => {
    if (!link) {
      const app = server.getClientVersion()?.name ?? "unknown app";
      const opening = connect(info, app, () => (link = undefined)).catch(async () => {
        // The Daemon went away since we last looked: start or find a new one.
        info = await ensureDaemon();
        return connect(info, app, () => (link = undefined));
      });
      opening.catch(() => (link = undefined));
      link = opening;
    }
    return link;
  };

  const forward = async (method: string, params: unknown) => (await daemon()).call(method, params);

  server.setRequestHandler(ListToolsRequestSchema, async () => (await forward(DaemonMethods.listTools, {})) as never);
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    (await forward(DaemonMethods.callTool, request.params)) as never,
  );

  await server.connect(new StdioServerTransport());
  // An App quits by closing our stdin. The open link to the Daemon would keep this
  // process alive after that, so leave: the Daemon ends the Session when the link drops.
  process.stdin.once("end", () => process.exit(0));
}

/**
 * Without a Daemon there is nothing to serve. Answer the App's first request with the
 * reason, so that the App can show it: one whose server just exits says only that the
 * connection closed. The App then quits by closing our stdin.
 */
async function refuseApp(error: Error): Promise<void> {
  console.error(error.message);
  const server = new Server({ name: "quickbrownfox", version: VERSION }, { capabilities: {} });
  server.setRequestHandler(InitializeRequestSchema, () => {
    throw error;
  });
  await server.connect(new StdioServerTransport());
  process.stdin.once("end", () => process.exit(1));
}

/**
 * Return a running Daemon's info, starting a Daemon if none answers. One older
 * than this forwarder is replaced: it would go on serving the old version's
 * commands after an update.
 */
async function ensureDaemon(): Promise<DaemonInfo> {
  const existing = await readDaemonInfo();
  if (existing?.draining) {
    // Already told to stop. It holds the extension's port until it exits.
    await waitForExit(existing.pid);
    // Its record is still there if it was killed. Another program may have its process id by now, and would look like a Daemon that is stopping.
    await removeDaemonInfo(existing.pid);
  } else if (existing && (await isDaemonUp(existing))) {
    if (!isNewer(VERSION, existing.version)) return existing;
    // It answered with the token from daemon.json, so the pid there is its own.
    stopDaemon(existing.pid);
    await waitForExit(existing.pid);
  }

  const start = await waitForDaemon(spawnDaemon(), existing?.pid);
  if ("info" in start) return start.info;
  // Wait for that one after all.
  if (start.failed === "stopping") return ensureDaemon();
  if (start.failed === "ports-in-use") {
    const ports = extensionPorts();
    throw new Error(
      `QuickBrownFox could not start its Daemon: ${namePorts(ports, "and")} ${ports.length > 1 ? "are all" : "is already"} in use. ` +
        `Set QUICKBROWNFOX_PORT in this App's MCP config to a free port from ${MIN_EXTENSION_PORT} to ${MAX_EXTENSION_PORT}, ` +
        `and the same port in the QuickBrownFox popup in Firefox. ${RUN_DOCTOR}`,
    );
  }
  throw new Error(`QuickBrownFox could not start its Daemon. See ${daemonLogPath()}. ${RUN_DOCTOR}`);
}

async function connect(info: DaemonInfo, app: string, onClose: () => void): Promise<RpcPeer> {
  const ws = await openSocket(info, { [APP_HEADER]: encodeAppName(app) });
  ws.on("close", onClose);
  return peerOver(ws, {}, {
    timeouts: DAEMON_METHOD_TIMEOUTS,
    closedMessage: "lost the link to the QuickBrownFox Daemon",
  });
}
