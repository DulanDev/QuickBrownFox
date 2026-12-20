/** The loopback ports on which the Daemon and the extension meet. */

/**
 * Where they meet unless the user picks a port: the Daemon takes the first free
 * one, and the extension looks on each in turn. 0.2.0 and older know only the
 * first. ADR 0012 says why these, and what a change of them would break.
 */
export const DEFAULT_EXTENSION_PORTS: readonly number[] = [8089, 14089, 24089];

/** The ports the user may pick in the popup. Those below are the system's. */
export const MIN_EXTENSION_PORT = 1024;
export const MAX_EXTENSION_PORT = 65535;

/** Ports as a message names them: "port 8089", or "ports 8089, 14089 or 24089". */
export function namePorts(ports: readonly number[], joinedBy: "or" | "and" = "or"): string {
  if (ports.length < 2) return `port ${ports.join()}`;
  return `ports ${ports.slice(0, -1).join(", ")} ${joinedBy} ${ports.at(-1)}`;
}
