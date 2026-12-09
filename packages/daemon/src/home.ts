import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_EXTENSION_PORT } from "@quickbrownfox/protocol";

/** What a running Daemon tells thin forwarders about itself. */
export interface DaemonInfo {
  /** Loopback port thin forwarders connect to. */
  port: number;
  pid: number;
  version: string;
  /** Secret a thin forwarder presents to the Daemon. */
  token: string;
  /** Loopback port the extension connects to. */
  extensionPort: number;
}

/** The QuickBrownFox home: `~/.quickbrownfox`, or `QUICKBROWNFOX_HOME`. */
export function homeDir(): string {
  return process.env.QUICKBROWNFOX_HOME || join(homedir(), ".quickbrownfox");
}

/** The port the extension connects to: 8089, or `QUICKBROWNFOX_PORT`. */
export function extensionPort(): number {
  const raw = process.env.QUICKBROWNFOX_PORT;
  if (!raw) return DEFAULT_EXTENSION_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`QUICKBROWNFOX_PORT must be a port number, not "${raw}"`);
  }
  return port;
}

export const daemonInfoPath = () => join(homeDir(), "daemon.json");
export const daemonLogPath = () => join(homeDir(), "daemon.log");

export async function readDaemonInfo(): Promise<DaemonInfo | undefined> {
  try {
    return JSON.parse(await readFile(daemonInfoPath(), "utf8")) as DaemonInfo;
  } catch {
    return undefined;
  }
}

/** Write daemon.json atomically and readable only by this user: it holds the token. */
export async function writeDaemonInfo(info: DaemonInfo): Promise<void> {
  const path = daemonInfoPath();
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  await rename(tmp, path);
}

/** Remove daemon.json if it still describes this process. */
export async function removeDaemonInfo(pid: number): Promise<void> {
  const info = await readDaemonInfo();
  if (info?.pid === pid) await rm(daemonInfoPath(), { force: true });
}
