/**
 * The Daemon: one per user. It owns the extension link and the command engine,
 * and serves the thin forwarders of every App.
 */
import { CONSENT_WAIT_MS, DaemonMethods, ExtensionMethods, METHOD_TIMEOUTS } from "@quickbrownfox/protocol";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { APP_HEADER, appNameFromHeader, PROBE_HEADER } from "./app-header.ts";
import { BROWSER_TOOL, callTool } from "./engine.ts";
import { ExtensionLink } from "./extension-link.ts";
import {
  DRAIN_MS,
  extensionPort as configuredExtensionPort,
  homeDir,
  removeDaemonInfo,
  writeDaemonInfo,
  type DaemonInfo,
} from "./home.ts";
import { peerOver } from "./link.ts";
import { Session } from "./session.ts";
import { VERSION } from "./version.ts";

/** Another Daemon or program listens on the port the extension connects to. */
export class PortInUseError extends Error {}

export async function runDaemon(): Promise<void> {
  await mkdir(homeDir(), { recursive: true, mode: 0o700 });
  const extensionPort = configuredExtensionPort();
  const token = randomBytes(32).toString("hex");
  const log = (message: string) => console.error(`${new Date().toISOString()} ${message}`);

  // The extension's link. Only extension pages may connect: a web page can
  // open a WebSocket to loopback too, but its Origin is never moz-extension:.
  // A local program can fake the Origin, so the link trusts only a paired,
  // signing extension (see extension-link.ts).
  // The link is ready before the port opens: an extension that is retrying can
  // connect at once, and one that nobody answers waits in vain.
  const link = await ExtensionLink.create({ log, timeouts: METHOD_TIMEOUTS });
  const extensionServer = new WebSocketServer({
    host: "127.0.0.1",
    port: extensionPort,
    verifyClient: ({ origin }: { origin?: string }) => origin?.startsWith("moz-extension://") ?? false,
  });
  extensionServer.on("connection", (ws) => link.accept(ws));
  await listening(extensionServer, `extension port ${extensionPort}`);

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

  // Each App's link, with how many of its calls are running.
  const apps = new Map<WebSocket, number>();
  let drained: (() => void) | undefined;
  /** While draining, close a link once it has no call left running. */
  const closeIfIdle = (ws: WebSocket) => {
    if (drained && apps.get(ws) === 0) ws.close();
  };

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
    apps.set(ws, 0);
    const running = (change: 1 | -1) => {
      if (apps.has(ws)) apps.set(ws, apps.get(ws)! + change);
    };
    peerOver(
      ws,
      {
        [DaemonMethods.listTools]: () => ({ tools: [BROWSER_TOOL] }),
        [DaemonMethods.callTool]: async ({ name, arguments: args }: { name: string; arguments?: Record<string, unknown> }) => {
          running(1);
          try {
            return await callTool({ ...context, consentDeadline: Date.now() + CONSENT_WAIT_MS }, name, args);
          } finally {
            running(-1);
            // After the reply is sent.
            setImmediate(closeIfIdle, ws);
          }
        },
      },
      { closedMessage: "app disconnected" },
    );
    ws.on("close", () => {
      session.ended = true;
      apps.delete(ws);
      if (apps.size === 0) drained?.();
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
  const info: DaemonInfo = { port, pid: process.pid, version: VERSION, token, extensionPort };
  await writeDaemonInfo(info);
  log(`daemon ${VERSION} started: pid ${process.pid}, app port ${port}, extension port ${extensionPort}`);

  /** Take no more Apps, and let the running calls finish, for up to DRAIN_MS. */
  const drain = async () => {
    log("stopping once the running calls are done");
    // Tells forwarders to wait for this Daemon to exit before they start another.
    await writeDaemonInfo({ ...info, draining: true }).catch(() => {});
    appServer.close();
    await new Promise<void>((resolve) => {
      drained = resolve;
      setTimeout(resolve, DRAIN_MS);
      if (apps.size === 0) resolve();
      for (const ws of apps.keys()) closeIfIdle(ws);
    });
  };

  let stopping = false;
  const shutdown = async () => {
    // Several forwarders may ask at once: the first one counts.
    if (stopping) return;
    stopping = true;
    if ([...apps.values()].some((calls) => calls > 0)) await drain();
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
          ? new PortInUseError(`${what} is in use: another Daemon or program is listening there`)
          : error,
      ),
    );
  });
}
