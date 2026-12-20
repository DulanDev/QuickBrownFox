import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** How long the system's own tool may take to answer. */
const LOOKUP_MS = 5_000;

/**
 * Which program listens on a port, as "node (process 123)", or undefined when
 * this computer can't tell: without `lsof`, as on Windows, or for a program of
 * another user. It asks the system and never connects to the port: Browser
 * Control MCP takes any visitor for its own add-on, and loses the real one.
 */
export async function findPortHolder(port: number): Promise<string | undefined> {
  // -F prints a line per field: "p" and the process id, then "c" and the program's name.
  const args = ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "+c", "0", "-Fpc"];
  const found = await promisify(execFile)("lsof", args, { timeout: LOOKUP_MS }).catch(() => undefined);
  const [, pid, name] = /^p(\d+)\nc(.+)$/m.exec(found?.stdout ?? "") ?? [];
  return pid && `${name} (process ${pid})`;
}
