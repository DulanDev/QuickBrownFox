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
  type RpcPeer,
} from "@quickbrownfox/protocol";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, InitializeRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { APP_HEADER, encodeAppName, PROBE_HEADER } from "./app-header.ts";
import {
  daemonLogPath,
  DRAIN_MS,
  extensionPort,
  homeDir,
  PORT_IN_USE_EXIT_CODE,
  readDaemonInfo,
  type DaemonInfo,
} from "./home.ts";
import { peerOver } from "./link.ts";
import { isNewer, VERSION } from "./version.ts";

const DAEMON_START_TIMEOUT_MS = 10_000;
/**
 * Once our Daemon finds its port in use, how long to look for the Daemon of another
 * forwarder: one that won the race to the port records itself a moment later.
 */
const RIVAL_DAEMON_MS = 3_000;
/** How long to wait for a Daemon to exit: a little more than it may drain. */
const DAEMON_EXIT_TIMEOUT_MS = DRAIN_MS + 5_000;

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
  } else if (existing && (await isDaemonUp(existing))) {
    if (!isNewer(VERSION, existing.version)) return existing;
    // It answered with the token from daemon.json, so the pid there is its own.
    stopDaemon(existing.pid);
    await waitForExit(existing.pid);
  }

  let portInUse = false;
  let deadline = Date.now() + DAEMON_START_TIMEOUT_MS;
  startDaemon().once("exit", (code) => {
    if (code !== PORT_IN_USE_EXIT_CODE) return;
    portInUse = true;
    deadline = Math.min(deadline, Date.now() + RIVAL_DAEMON_MS);
  });
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    const info = await readDaemonInfo();
    // Another forwarder may have won the race to start one: any live Daemon will do.
    if (info && info.pid !== existing?.pid && (await isDaemonUp(info))) return info;
    // An old Daemon began to stop just after we looked, and still holds the port: wait for it after all.
    if (portInUse && info?.draining && isAlive(info.pid)) return ensureDaemon();
  }
  if (portInUse) {
    throw new Error(
      `QuickBrownFox could not start its Daemon: port ${extensionPort()} is already in use. ` +
        `Set QUICKBROWNFOX_PORT in this App's MCP config to a free port from ${MIN_EXTENSION_PORT} to ${MAX_EXTENSION_PORT}, ` +
        "and the same port in the QuickBrownFox popup in Firefox.",
    );
  }
  throw new Error(`QuickBrownFox could not start its Daemon. See ${daemonLogPath()}.`);
}

function stopDaemon(pid: number): void {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // It has just gone, as when another App's forwarder replaced it first.
  }
}

/** Wait for a Daemon to exit, or until it has had long enough. */
async function waitForExit(pid: number): Promise<void> {
  const deadline = Date.now() + DAEMON_EXIT_TIMEOUT_MS;
  while (isAlive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startDaemon(): ChildProcess {
  mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  const logFd = openSync(daemonLogPath(), "a", 0o600);
  const cli = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [cli, "daemon"], {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: process.env,
  });
  child.unref();
  return child;
}

async function isDaemonUp(info: DaemonInfo): Promise<boolean> {
  try {
    const ws = await openSocket(info, { [PROBE_HEADER]: "1" });
    ws.close();
    return true;
  } catch {
    return false;
  }
}

async function connect(info: DaemonInfo, app: string, onClose: () => void): Promise<RpcPeer> {
  const ws = await openSocket(info, { [APP_HEADER]: encodeAppName(app) });
  ws.on("close", onClose);
  return peerOver(ws, {}, {
    timeouts: DAEMON_METHOD_TIMEOUTS,
    closedMessage: "lost the link to the QuickBrownFox Daemon",
  });
}

function openSocket(info: DaemonInfo, headers: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${info.port}`, {
      headers: { authorization: `Bearer ${info.token}`, ...headers },
    });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}
