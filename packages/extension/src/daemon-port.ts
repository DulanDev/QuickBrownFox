/**
 * The ports the extension looks for the Daemon on: only the one the user chose
 * in the popup, else the default list. Only the popup changes that: no RPC
 * method does. The host is always 127.0.0.1 (see line.ts).
 */
import { DEFAULT_EXTENSION_PORTS, MAX_EXTENSION_PORT, MIN_EXTENSION_PORT } from "@quickbrownfox/protocol";

const STORAGE_KEY = "daemonPort";
/** The ports in the user's range that Firefox never connects to, as other protocols use them. */
const BLOCKED_BY_FIREFOX = [
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
];

/** Where to look for the Daemon. */
export interface DaemonPorts {
  /** The ports to look on, first choice first. */
  ports: readonly number[];
  /** The user chose the port, so there is only that one. */
  chosen: boolean;
}

export type PortCheck = { ok: true; port: number } | { ok: false; reason: string };
/** Whether the user's change was saved, and the ports to look on from now on. */
export type PortResult = ({ ok: true } & DaemonPorts) | { ok: false; reason: string };

/** The port the user typed, or why the extension can't use it. */
export function checkPort(input: string): PortCheck {
  const digits = input.trim();
  const port = /^\d+$/.test(digits) ? Number(digits) : NaN;
  if (!(port >= MIN_EXTENSION_PORT && port <= MAX_EXTENSION_PORT)) {
    return { ok: false, reason: `The port must be a whole number from ${MIN_EXTENSION_PORT} to ${MAX_EXTENSION_PORT}.` };
  }
  if (BLOCKED_BY_FIREFOX.includes(port)) return { ok: false, reason: `Firefox blocks port ${port}. Choose another one.` };
  return { ok: true, port };
}

/** The ports to look on now. */
export async function daemonPorts(): Promise<DaemonPorts> {
  const { [STORAGE_KEY]: port } = await browser.storage.local.get(STORAGE_KEY);
  return typeof port === "number" ? { ports: [port], chosen: true } : { ports: await defaultPorts(), chosen: false };
}

/** The default list, unless the extension was built for other ports. */
async function defaultPorts(): Promise<readonly number[]> {
  try {
    const packaged = await (await fetch(browser.runtime.getURL("config.json"))).json();
    if (Array.isArray(packaged.daemonPorts)) return packaged.daemonPorts;
  } catch {
    // Fall through to the default list.
  }
  return DEFAULT_EXTENSION_PORTS;
}

/** The user saved a port in the popup. A refused one changes nothing. */
export async function choosePort(input: string): Promise<PortResult> {
  const checked = checkPort(input);
  if (!checked.ok) return checked;
  return saving(() => browser.storage.local.set({ [STORAGE_KEY]: checked.port }));
}

/** The user went back to the default list. */
export async function resetPort(): Promise<PortResult> {
  return saving(() => browser.storage.local.remove(STORAGE_KEY));
}

async function saving(save: () => Promise<void>): Promise<PortResult> {
  try {
    await save();
    return { ok: true, ...(await daemonPorts()) };
  } catch (error) {
    console.warn(`QuickBrownFox could not save the Daemon port: ${String(error)}`);
    return { ok: false, reason: "Firefox could not save the port. Try again." };
  }
}
