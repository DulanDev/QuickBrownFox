/**
 * `npx @dulanh/quickbrownfox doctor`: finds the first step of the connection
 * that fails, and says what to do. It asks the Daemon only once the steps
 * before that are in order.
 */
import type { ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { DaemonMethods, DEFAULT_EXTENSION_PORTS, RpcError, type ExtensionState, type InspectResult } from "@quickbrownfox/protocol";
import type { WebSocket } from "ws";
import { DOCTOR_HEADER } from "./app-header.ts";
import { diagnose, type DaemonFacts, type Facts, type HomeFacts } from "./diagnosis.ts";
import { daemonInfoPath, daemonLogPath, extensionPorts, homeDir, pairingPath, readDaemonInfo, type DaemonInfo } from "./home.ts";
import { peerOver } from "./link.ts";
import { findPortHolder } from "./port-holder.ts";
import { findRunningDaemon, isAlive, openSocket } from "./running-daemon.ts";
import { spawnDaemon, waitForDaemon, waitForExit, type StartFailure } from "./start-daemon.ts";

/**
 * How long an add-on may take to connect. It looks for a Daemon every 5 seconds,
 * and for up to 3 more on each port where another program holds it up (ADR 0012).
 */
const CONNECT_MS = 15_000;
/** How long a Daemon may take to answer: longer than it waits for the extension's own answer. */
const ANSWER_MS = 10_000;

/** The user presses Ctrl-C, ends the process or closes the terminal. */
const LEAVING = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export async function runDoctor(): Promise<void> {
  console.error("Checking the connection. This can take a few seconds.\n");
  const { healthy, text } = diagnose(await findFacts());
  // A Daemon that hangs may still hold a socket of ours: don't wait for it.
  process.stdout.write(`${text}\n`, () => process.exit(healthy ? 0 : 1));
}

/** Look at one step after the other, up to the first that fails. */
async function findFacts(): Promise<Facts> {
  const facts: Facts = { node: process.versions.node, platform: process.platform, home: await inspectHome() };
  if (!diagnose(facts).healthy) return facts;

  const recorded = await readDaemonInfo();
  if (!recorded) return { ...facts, ...(await inspectNewDaemon()) };
  const running = await within(ANSWER_MS, findRunningDaemon()).catch(() => "silent" as const);
  // The record of a Daemon that was killed may name a port that another program has by now.
  if (running === "silent" && isAlive(recorded.pid)) return { ...facts, daemon: { problem: "silent", pid: recorded.pid } };
  return { ...facts, ...(running && running !== "silent" ? await inspectDaemon(running) : await inspectNewDaemon()) };
}

type DaemonAndExtension = Partial<Pick<Facts, "home" | "daemon" | "extension">>;

/** Start a Daemon for the check, and stop it again. */
async function inspectNewDaemon(): Promise<DaemonAndExtension> {
  let ports: readonly number[];
  try {
    ports = extensionPorts();
  } catch {
    return { daemon: { problem: "bad-port-setting" } };
  }
  let child: ChildProcess;
  try {
    child = spawnDaemon();
  } catch {
    // Its home folder or log can't be made after all. The error itself would show the full path.
    return { home: { path: shown(homeDir()), problem: "no-access" } };
  }
  // Left running, it would keep this terminal's settings, such as its port, from the Apps that come later.
  // But one that an App has come to use stays. Another App's Daemon may have won the race: then ours is of no use.
  let inUse = false;
  const stop = () => void (inUse || child.kill());
  const interrupted = () => {
    stop();
    process.exit(130);
  };
  for (const signal of LEAVING) process.once(signal, interrupted);
  try {
    const start = await waitForDaemon(child);
    if ("info" in start) {
      const startedHere = start.info.pid === child.pid;
      return await inspectDaemon(start.info, startedHere, (apps) => (inUse = startedHere && apps > 0));
    }
    return { daemon: await explainFailure(start.failed, ports) };
  } finally {
    stop();
    if (!inUse && child.pid !== undefined) await waitForExit(child.pid);
    for (const signal of LEAVING) process.off(signal, interrupted);
  }
}

async function explainFailure(failure: StartFailure, ports: readonly number[]): Promise<DaemonFacts> {
  switch (failure) {
    case "ports-in-use":
      return { problem: "ports-in-use", ports: await findPortHolders(ports) };
    case "stopping":
      return { problem: "stopping" };
    case "unknown":
      return { problem: "cannot-start", log: shown(daemonLogPath()) };
  }
}

/**
 * Ask a running Daemon about the extension, for as long as one may still be on
 * its way. `onApps` hears how many Apps use the Daemon.
 */
async function inspectDaemon(info: DaemonInfo, startedHere = false, onApps?: (apps: number) => void): Promise<DaemonAndExtension> {
  // One that is stopping takes no more connections.
  if (info.draining) return { daemon: { problem: "stopping" } };
  let ws: WebSocket | undefined;
  try {
    ws = await within(ANSWER_MS, openSocket(info, { [DOCTOR_HEADER]: "1" }));
    const peer = peerOver(ws, {}, { timeouts: { [DaemonMethods.inspect]: ANSWER_MS }, closedMessage: "lost the link to the Daemon" });
    const deadline = Date.now() + CONNECT_MS;
    for (;;) {
      const { apps, extension } = await peer.call<InspectResult>(DaemonMethods.inspect);
      onApps?.(apps);
      if (isSettled(extension) || Date.now() > deadline) {
        const { version, extensionPort: port } = info;
        // An older add-on looks only there.
        const firstPortHolder =
          extension.state === "absent" && port !== DEFAULT_EXTENSION_PORTS[0] ? await findPortHolder(DEFAULT_EXTENSION_PORTS[0]!) : undefined;
        return { daemon: { version, port, startedHere, firstPortHolder }, extension };
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  } catch (error) {
    const code = error instanceof RpcError ? error.code : undefined;
    if (code === "UNKNOWN_METHOD") return { daemon: { problem: "older", version: info.version } };
    if (code === "TIMEOUT") return { daemon: { problem: "silent", pid: info.pid } };
    // It answered a moment ago, and has gone: an App may be replacing it with a newer one.
    return { daemon: { problem: "stopping" } };
  } finally {
    ws?.close();
  }
}

/** What `promise` gives, or an error when that takes longer than `ms`. */
function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new RpcError("TIMEOUT", `no answer in ${ms} ms`)), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Whether waiting can't help: the paired add-on may still be looking for the Daemon, also while another profile's is there. */
const isSettled = (extension: ExtensionState) =>
  extension.state === "paired" || extension.state === "silent" || (extension.state === "unpaired" && !extension.anotherPaired);

/** The ports, each with the program that listens there. */
const findPortHolders = (ports: readonly number[]) =>
  Promise.all(ports.map(async (port) => ({ port, program: await findPortHolder(port) })));

/** Whether the Daemon can use its home folder, or make it. Only asks: it writes nothing there. */
async function inspectHome(): Promise<HomeFacts> {
  const home = homeDir();
  const path = shown(home);
  const found = await stat(home).catch(() => undefined);
  if (!found) return (await mayMake(home)) ? { path } : { path, problem: "cannot-make" };
  if (!found.isDirectory()) return { path, problem: "not-a-folder" };
  if (!(await may(home, constants.R_OK | constants.W_OK | constants.X_OK))) return { path, problem: "no-access" };
  for (const file of [daemonInfoPath(), pairingPath(), daemonLogPath()]) {
    const there = await stat(file).catch(() => undefined);
    if (there && !there.isFile()) return { path: shown(file), problem: "not-a-file" };
    if (there && !(await may(file, constants.R_OK | constants.W_OK))) return { path: shown(file), problem: "no-access" };
  }
  return { path };
}

/** Whether a folder that isn't there can be made: the nearest folder above it takes new ones. */
async function mayMake(folder: string): Promise<boolean> {
  for (let above = dirname(folder); ; above = dirname(above)) {
    const found = await stat(above).catch(() => undefined);
    if (found) return found.isDirectory() && (await may(above, constants.W_OK | constants.X_OK));
    if (above === dirname(above)) return false;
  }
}

const may = (path: string, mode: number) => access(path, mode).then(() => true, () => false);

/** A path in QuickBrownFox's home as the output may show it: a full path names the user, or what they work on. */
function shown(path: string): string {
  const inHome = relative(homedir(), path);
  if (!inHome.startsWith("..") && !isAbsolute(inHome)) return join("~", inHome);
  return join("$QUICKBROWNFOX_HOME", relative(homeDir(), path));
}
