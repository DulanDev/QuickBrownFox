/** One Daemon per user: how a starting one finds another, and how two that start at once take turns. */
import { readFileSync, rmSync } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocket } from "ws";
import { PROBE_HEADER } from "./app-header.ts";
import { homeDir, readDaemonInfo, type DaemonInfo } from "./home.ts";

/** The longest a Daemon takes to start. A lock older than this was left behind. */
const STARTUP_MS = 10_000;

/** The Daemon of this home folder that runs now, or is still stopping. Never this process. */
export async function findRunningDaemon(): Promise<DaemonInfo | undefined> {
  const info = await readDaemonInfo();
  if (!info || info.pid === process.pid) return undefined;
  // One that is stopping takes no more Apps, so it can't be asked.
  return (info.draining ? isAlive(info.pid) : await isDaemonUp(info)) ? info : undefined;
}

export async function isDaemonUp(info: DaemonInfo): Promise<boolean> {
  try {
    const ws = await openSocket(info, { [PROBE_HEADER]: "1" });
    ws.close();
    return true;
  } catch {
    return false;
  }
}

/** Open a WebSocket to a Daemon's port for Apps. */
export function openSocket(info: DaemonInfo, headers: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${info.port}`, {
      headers: { authorization: `Bearer ${info.token}`, ...headers },
    });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A starting Daemon's turn. */
export interface StartupTurn {
  /** Whether it still holds the lock: another one takes it when this one looks dead, or is too slow. */
  isOurs(): Promise<boolean>;
  /** Let the next one start. Exiting does that too. */
  end(): void;
}

/**
 * Wait for the turn to start. Two Apps that open at
 * once each start a Daemon. The port used to stop the second one, but with a
 * list it would just take the next port. So one at a time chooses its port and
 * records itself, and the next one finds it recorded.
 */
export async function takeStartupTurn(): Promise<StartupTurn> {
  const path = join(homeDir(), "daemon.lock");
  const id = String(process.pid);
  const end = () => {
    process.off("exit", end);
    try {
      if (readFileSync(path, "utf8") === id) rmSync(path, { force: true });
    } catch {
      // Already gone.
    }
  };
  const deadline = Date.now() + STARTUP_MS;
  for (;;) {
    try {
      await writeFile(path, id, { flag: "wx", mode: 0o600 });
      process.once("exit", end);
      return { isOurs: async () => (await readFile(path, "utf8").catch(() => "")) === id, end };
    } catch (error) {
      // Windows says EPERM for a file that is just being removed.
      const { code } = error as NodeJS.ErrnoException;
      if ((code !== "EEXIST" && code !== "EPERM") || Date.now() > deadline) throw error;
    }
    if (await isLeftBehind(path)) await rm(path, { force: true });
    else await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Whether the Daemon that took the lock was killed before it removed it. */
async function isLeftBehind(path: string): Promise<boolean> {
  try {
    const { mtimeMs } = await stat(path);
    if (Date.now() - mtimeMs > STARTUP_MS) return true;
    const pid = Number(await readFile(path, "utf8"));
    // Empty for an instant, between making the file and writing to it.
    return pid > 0 && !isAlive(pid);
  } catch {
    // Removed meanwhile.
    return false;
  }
}
