/**
 * The port the extension looks for the Daemon on: the one the user chose in the
 * popup, else the packaged default. Only the popup changes it: no RPC method
 * does. The host is always 127.0.0.1 (see daemon-link.ts).
 */
import { DEFAULT_EXTENSION_PORT } from "@quickbrownfox/protocol";

const STORAGE_KEY = "daemonPort";
/** Ports below this are the system's: a Daemon run by the user can't count on one. */
const MIN_PORT = 1024;
const MAX_PORT = 65535;

export type PortResult = { ok: true; port: number } | { ok: false; reason: string };

/** The port `input` names, or undefined unless it is a whole number from 1024 to 65535. */
export function parsePort(input: string): number | undefined {
  const digits = input.trim();
  const port = /^\d+$/.test(digits) ? Number(digits) : NaN;
  return port >= MIN_PORT && port <= MAX_PORT ? port : undefined;
}

/** The port to use now. */
export async function daemonPort(): Promise<number> {
  const { [STORAGE_KEY]: chosen } = await browser.storage.local.get(STORAGE_KEY);
  return typeof chosen === "number" ? chosen : defaultPort();
}

/** The packaged default: 8089, unless the extension was built for another port. */
export async function defaultPort(): Promise<number> {
  try {
    const packaged = await (await fetch(browser.runtime.getURL("config.json"))).json();
    if (typeof packaged.daemonPort === "number") return packaged.daemonPort;
  } catch {
    // Fall through to the built-in default.
  }
  return DEFAULT_EXTENSION_PORT;
}

/** The user saved a port in the popup. A refused one leaves the old one in use. */
export async function choosePort(input: string): Promise<PortResult> {
  const port = parsePort(input);
  if (port === undefined) return { ok: false, reason: `The port must be a whole number from ${MIN_PORT} to ${MAX_PORT}.` };
  // The default is kept by storing nothing, so the popup offers the way back only from another port.
  if (port === (await defaultPort())) return resetPort();
  return saving(port, () => browser.storage.local.set({ [STORAGE_KEY]: port }));
}

/** The user went back to the packaged default. */
export async function resetPort(): Promise<PortResult> {
  return saving(await defaultPort(), () => browser.storage.local.remove(STORAGE_KEY));
}

async function saving(port: number, save: () => Promise<void>): Promise<PortResult> {
  try {
    await save();
    return { ok: true, port };
  } catch (error) {
    console.warn(`QuickBrownFox could not save the Daemon port: ${String(error)}`);
    return { ok: false, reason: "Firefox could not save the port. Try again." };
  }
}
