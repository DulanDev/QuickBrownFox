/**
 * The port the extension looks for the Daemon on: the one the user chose in the
 * popup, else the packaged default. Only the popup changes it: no RPC method
 * does. The host is always 127.0.0.1 (see daemon-link.ts).
 */
import { DEFAULT_EXTENSION_PORT, MAX_EXTENSION_PORT, MIN_EXTENSION_PORT } from "@quickbrownfox/protocol";

const STORAGE_KEY = "daemonPort";
/** The ports in the user's range that Firefox never connects to, as other protocols use them. */
const BLOCKED_BY_FIREFOX = [
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
];

export type PortResult = { ok: true; port: number } | { ok: false; reason: string };

/** The port the user typed, or why the extension can't use it. */
export function checkPort(input: string): PortResult {
  const digits = input.trim();
  const port = /^\d+$/.test(digits) ? Number(digits) : NaN;
  if (!(port >= MIN_EXTENSION_PORT && port <= MAX_EXTENSION_PORT)) {
    return { ok: false, reason: `The port must be a whole number from ${MIN_EXTENSION_PORT} to ${MAX_EXTENSION_PORT}.` };
  }
  if (BLOCKED_BY_FIREFOX.includes(port)) return { ok: false, reason: `Firefox blocks port ${port}. Choose another one.` };
  return { ok: true, port };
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
  const checked = checkPort(input);
  if (!checked.ok) return checked;
  const { port } = checked;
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
