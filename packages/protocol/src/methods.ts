/** Methods the extension answers for the Daemon. */
export const ExtensionMethods = {
  /** Round trip that proves the extension is alive. */
  ping: "extension.ping",
} as const;

export interface PingResult {
  extensionVersion: string;
  browserVersion: string;
}

/** Methods the Daemon answers for a thin forwarder. */
export const DaemonMethods = {
  listTools: "tools.list",
  callTool: "tools.call",
} as const;

/** Per-method timeouts; anything not listed uses the 30 s default. */
export const METHOD_TIMEOUTS: Record<string, number> = {
  [ExtensionMethods.ping]: 5_000,
};

/** Loopback port the extension connects to unless the user picks another. */
export const DEFAULT_EXTENSION_PORT = 8089;
