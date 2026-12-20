/**
 * What to do about a broken connection, said to whoever reads it: an agent
 * passes it on, and the user who runs `doctor` does it.
 */
import { DEFAULT_EXTENSION_PORTS, MAX_EXTENSION_PORT, MIN_EXTENSION_PORT, type Half } from "@quickbrownfox/protocol";

export type Reader = "agent" | "user";

/** For an error that may have causes the Daemon or the forwarder can't see. */
export const RUN_DOCTOR = "To find out what is wrong, run in a terminal: npx @dulanh/quickbrownfox doctor";

export const DIFFERENT_KEY = "The QuickBrownFox add-on and the Daemon hold a different Pairing key.";

/** For an add-on the Daemon refused. Ends with what to do after the wait. */
export const TRIES_AGAIN = "The add-on tries again by itself. Wait a few seconds,";

/** How to move both halves to a port that is free. */
export const howToChangePort = (reader: Reader) =>
  `Set QUICKBROWNFOX_PORT in ${reader === "agent" ? "this App's" : "your AI app's"} MCP config to a free port from ` +
  `${MIN_EXTENSION_PORT} to ${MAX_EXTENSION_PORT}, and the same port in the QuickBrownFox popup in Firefox.`;

/** How to get the add-on to connect to the Daemon on `port`. */
export function howToConnect(port: number, reader: Reader): string {
  const they = reader === "agent" ? "they " : "";
  return (
    `${reader === "agent" ? "Ask the user to open" : "Open"} Firefox with the QuickBrownFox add-on ` +
    `installed and enabled. This Daemon is on port ${port}: if the add-on's popup looks on another port, ` +
    `${they}click Use default ports there, or save this port under Daemon port.` +
    (port === DEFAULT_EXTENSION_PORTS[0]
      ? ""
      : ` An add-on older than 0.3.0 looks only on port ${DEFAULT_EXTENSION_PORTS[0]}: ${they}update it first.`)
  );
}

/** How to update the older half. */
export function howToUpdate(older: Half, reader: Reader): string {
  const agent = reader === "agent";
  return older === "extension"
    ? `${agent ? "Ask the user to update" : "Update"} it: in Firefox ${agent ? "they " : ""}open about:addons, click the gear button and choose Check for Updates.`
    : `${agent ? "Ask the user to restart their" : "Restart your"} AI app: that fetches the newest Daemon.`;
}
