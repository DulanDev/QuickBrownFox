/**
 * The Daemon: one per user. It owns the extension link and the command engine,
 * and serves the thin forwarders of every App.
 */
import { DaemonMethods, ExtensionMethods, METHOD_TIMEOUTS } from "@quickbrownfox/protocol";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { APP_HEADER, appNameFromHeader, PROBE_HEADER } from "./app-header.ts";
import { BROWSER_TOOL, callTool } from "./engine.ts";
import { ExtensionLink } from "./extension-link.ts";
import { extensionPort as configuredExtensionPort, homeDir, removeDaemonInfo, writeDaemonInfo } from "./home.ts";
import { peerOver } from "./link.ts";
import { Session } from "./session.ts";
import { VERSION } from "./version.ts";

export async function runDaemon(): Promise<void> {
  await mkdir(homeDir(), { recursive: true, mode: 0o700 });
  const extensionPort = configuredExtensionPort();
  const token = randomBytes(32).toString("hex");
  const log = (message: string) => console.error(`${new Date().toISOString()} ${message}`);

  // The extension's link. Only extension pages may connect: a web page can
  // open a WebSocket to loopback too, but its Origin is never moz-extension:.
  // A local program can fake the Origin, so the link trusts only a paired,
  // signing extension (see extension-link.ts).
  const extensionServer = new WebSocketServer({
    host: "127.0.0.1",
    port: extensionPort,
    verifyClient: ({ origin }: { origin?: string }) => origin?.startsWith("moz-extension://") ?? false,
  });
  await listening(extensionServer, `extension port ${extensionPort}`);

  const link = await ExtensionLink.create({ log, timeouts: METHOD_TIMEOUTS });
  extensionServer.on("connection", (ws) => link.accept(ws));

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

  appServer.on("connection", (ws, req) => {
    // A forwarder checking that the Daemon is up is not an App: it gets no Session.
    if (req.headers[PROBE_HEADER] !== undefined) {
      ws.close();
      return;
    }
    const app = appNameFromHeader(req.headers[APP_HEADER]);
    const session = new Session(app);
    const context = { extension: () => link.extension(), extensionPort, session };
    log(`app connected: ${app} (session ${session.ref.id})`);
    peerOver(
      ws,
      {
        [DaemonMethods.listTools]: () => ({ tools: [BROWSER_TOOL] }),
        [DaemonMethods.callTool]: ({ name, arguments: args }: { name: string; arguments?: Record<string, unknown> }) =>
          callTool(context, name, args),
      },
      { closedMessage: "app disconnected" },
    );
    ws.on("close", () => {
      session.ended = true;
      log(`app disconnected: ${app} (session ${session.ref.id})`);
      // Let the extension free the Session's agent tab group for the App's next Session.
      try {
        link.extension()?.call(ExtensionMethods.sessionEnded, { session: session.ref }).catch(() => {});
      } catch {
        // Not paired: the extension has no group of this Session's.
      }
    });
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
