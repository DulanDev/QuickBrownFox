/** Starting the Daemon as a process of its own, and stopping it. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ALREADY_RUNNING_EXIT_CODE,
  daemonLogPath,
  DRAIN_MS,
  homeDir,
  PORT_IN_USE_EXIT_CODE,
  readDaemonInfo,
  type DaemonInfo,
} from "./home.ts";
import { isAlive, isDaemonUp } from "./running-daemon.ts";

const DAEMON_START_TIMEOUT_MS = 10_000;
/**
 * Once our Daemon finds its ports in use, or another Daemon, how long to look for the one of
 * another forwarder: one older than 0.3.0 records itself a moment after it took the port.
 */
const RIVAL_DAEMON_MS = 3_000;
/** How long to wait for a Daemon to exit: a little more than it may drain. */
const DAEMON_EXIT_TIMEOUT_MS = DRAIN_MS + 5_000;

/** Why there is no Daemon: its ports are in use, another one is still stopping, or the log says. */
export type StartFailure = "ports-in-use" | "stopping" | "unknown";

/** The Daemon that runs now, which may be one that another App started meanwhile. */
export type DaemonStart = { info: DaemonInfo } | { failed: StartFailure };

/** Wait until the Daemon just spawned, or another one, answers. `previous` is the process id of one that has gone. */
export async function waitForDaemon(child: ChildProcess, previous?: number): Promise<DaemonStart> {
  /** Why our Daemon did not start: another one or other programs are in its place. */
  let blocked: typeof PORT_IN_USE_EXIT_CODE | typeof ALREADY_RUNNING_EXIT_CODE | undefined;
  let deadline = Date.now() + DAEMON_START_TIMEOUT_MS;
  child.once("exit", (code) => {
    if (code !== PORT_IN_USE_EXIT_CODE && code !== ALREADY_RUNNING_EXIT_CODE) return;
    blocked = code;
    deadline = Math.min(deadline, Date.now() + RIVAL_DAEMON_MS);
  });
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    const info = await readDaemonInfo();
    // Another forwarder may have won the race to start one: any live Daemon will do.
    if (info && info.pid !== previous && (await isDaemonUp(info))) return { info };
    // An old Daemon began to stop just after we looked.
    if (blocked && info?.draining && isAlive(info.pid)) return { failed: "stopping" };
  }
  return { failed: blocked === PORT_IN_USE_EXIT_CODE ? "ports-in-use" : "unknown" };
}

/** Start a Daemon. Follow it with `waitForDaemon`. */
export function spawnDaemon(): ChildProcess {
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

export function stopDaemon(pid: number): void {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // It has just gone, as when another App's forwarder replaced it first.
  }
}

/** Wait for a Daemon to exit, or until it has had long enough. */
export async function waitForExit(pid: number): Promise<void> {
  const deadline = Date.now() + DAEMON_EXIT_TIMEOUT_MS;
  while (isAlive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
}
