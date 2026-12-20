import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_EXTENSION_PORTS } from "@quickbrownfox/protocol";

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
  /** Set once the Daemon takes no more Apps: it exits when its running calls are done. */
  draining?: boolean;
}

/** The exit codes of a Daemon that can't start, by which the forwarder that started it learns why. */
export const PORT_IN_USE_EXIT_CODE = 98;
export const ALREADY_RUNNING_EXIT_CODE = 99;

/** The longest a Daemon told to stop lets its running calls go on. */
export const DRAIN_MS = 30_000;

/** The QuickBrownFox home: `~/.quickbrownfox`, or `QUICKBROWNFOX_HOME`. */
export function homeDir(): string {
  return process.env.QUICKBROWNFOX_HOME || join(homedir(), ".quickbrownfox");
}

/**
 * The ports for the extension's link, of which the Daemon takes the first free
 * one: the default list, or only the user's `QUICKBROWNFOX_PORT`. That may also
 * be a list of its own, separated by commas, for an extension built with the same one.
 */
export function extensionPorts(): readonly number[] {
  const raw = process.env.QUICKBROWNFOX_PORT;
  if (!raw) return DEFAULT_EXTENSION_PORTS;
  const ports = raw.split(",").map(Number);
  if (ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error(`QUICKBROWNFOX_PORT must be a port number, not "${raw}"`);
  }
  return ports;
}

export const daemonInfoPath = () => join(homeDir(), "daemon.json");
export const pairingPath = () => join(homeDir(), "pairing.json");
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

/** Remove daemon.json if it still describes the Daemon with this process id. */
export async function removeDaemonInfo(pid: number): Promise<void> {
  const info = await readDaemonInfo();
  if (info?.pid === pid) await rm(daemonInfoPath(), { force: true });
}

/** What the Daemon keeps about its Pairing with one Firefox profile. */
export interface PairingRecord {
  profileId: string;
  /** The Pairing key, hex. */
  key: string;
}


/** The stored Pairing, or undefined when there is none. Throws when the file is there but can't be read. */
export async function readPairing(): Promise<PairingRecord | undefined> {
  let text: string;
  try {
    text = await readFile(pairingPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const record = JSON.parse(text) as Partial<PairingRecord>;
    if (typeof record.profileId === "string" && typeof record.key === "string") {
      return { profileId: record.profileId, key: record.key };
    }
  } catch {
    // Not a Pairing record: not paired.
  }
  return undefined;
}

/** Write pairing.json atomically and readable only by this user: it holds the key. */
export async function writePairing(record: PairingRecord): Promise<void> {
  const path = pairingPath();
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
  await rename(tmp, path);
}

export async function removePairing(): Promise<void> {
  await rm(pairingPath(), { force: true });
}
