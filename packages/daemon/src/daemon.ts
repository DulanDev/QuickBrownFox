/**
 * The Daemon: one per user. It owns the extension link and the command engine,
 * and serves the thin forwarders of every App.
 */
import { METHOD_TIMEOUTS, DaemonMethods, type RpcPeer } from "@quickbrownfox/protocol";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { BROWSER_TOOL, callTool } from "./engine.ts";
import { extensionPort as configuredExtensionPort, homeDir, removeDaemonInfo, writeDaemonInfo } from "./home.ts";
import { peerOver } from "./link.ts";
import { VERSION } from "./version.ts";

export async function runDaemon(): Promise<void> {
  await mkdir(homeDir(), { recursive: true, mode: 0o700 });
  const extensionPort = configuredExtensionPort();
  const token = randomBytes(32).toString("hex");
  const log = (message: string) => console.error(`${new Date().toISOString()} ${message}`);

  // The extension's link. Only extension pages may connect: a web page can
  // open a WebSocket to loopback too, but its Origin is never moz-extension:.
  const extensionServer = new WebSocketServer({
    host: "127.0.0.1",
    port: extensionPort,
    verifyClient: ({ origin }: { origin?: string }) => origin?.startsWith("moz-extension://") ?? false,
  });
  await listening(extensionServer, `extension port ${extensionPort}`);

  let extension: RpcPeer | undefined;
  extensionServer.on("connection", (ws) => {
    // One extension at a time; the newest connection wins.
    for (const other of extensionServer.clients) if (other !== ws) other.close();
    const peer = peerOver(ws, {}, { timeouts: METHOD_TIMEOUTS, closedMessage: "extension disconnected" });
    extension = peer;
    log("extension connected");
    ws.on("close", () => {
      if (extension === peer) extension = undefined;
      log("extension disconnected");
    });
  });

  // Apps' link (their thin forwarders), on a random port, guarded by the token in daemon.json.
  const expected = Buffer.from(`Bearer ${token}`);
  const appServer = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    verifyClient: ({ req }: { req: { headers: Record<string, string | string[] | undefined> } }) => {
      const given = Buffer.from(String(req.headers.authorization ?? ""));
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
  });
  await listening(appServer, "app port");

  const context = { extension: () => extension, extensionPort };
  appServer.on("connection", (ws, req) => {
    const app = String(req.headers["x-quickbrownfox-app"] ?? "unknown app");
    log(`app connected: ${app}`);
    peerOver(
      ws,
      {
        [DaemonMethods.listTools]: () => ({ tools: [BROWSER_TOOL] }),
        [DaemonMethods.callTool]: ({ name, arguments: args }: { name: string; arguments?: Record<string, unknown> }) =>
          callTool(context, name, args),
      },
      { closedMessage: "app disconnected" },
    );
    ws.on("close", () => log(`app disconnected: ${app}`));
  });

  const { port } = appServer.address() as AddressInfo;
  await writeDaemonInfo({ port, pid: process.pid, version: VERSION, token, extensionPort });
  log(`daemon ${VERSION} started: pid ${process.pid}, app port ${port}, extension port ${extensionPort}`);

  const shutdown = async () => {
    await removeDaemonInfo(process.pid);
    extensionServer.close();
    appServer.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

function listening(server: WebSocketServer, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", (error: NodeJS.ErrnoException) =>
      reject(
        error.code === "EADDRINUSE"
          ? new Error(`${what} is in use: another Daemon or program is listening there`)
          : error,
      ),
    );
  });
}
