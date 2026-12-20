/**
 * How a thin forwarder tells the Daemon who it is: its App's name, or that it
 * is only checking that the Daemon is up. `doctor` says that it is no App either.
 */

/** The header a thin forwarder sends its App's name in, URI-encoded so any name fits in a header. */
export const APP_HEADER = "x-quickbrownfox-app";
/** The header a thin forwarder sends when it only checks that the Daemon is up. It gets no Session. */
export const PROBE_HEADER = "x-quickbrownfox-probe";
/** The header `doctor` sends: it may only inspect the link to the extension, and gets no Session. */
export const DOCTOR_HEADER = "x-quickbrownfox-doctor";

/** The longest App name the Daemon keeps, in characters. The name titles a tab group, so it stays short. */
const MAX_APP_NAME_CHARS = 60;

/** The value to send in APP_HEADER for an App's name. */
export function encodeAppName(name: string): string {
  return encodeURIComponent(name);
}

/** The App's name from APP_HEADER's value: decoded, on one line, trimmed and capped. */
export function appNameFromHeader(header: string | string[] | undefined): string {
  let name = (Array.isArray(header) ? header[0] : header) ?? "";
  try {
    name = decodeURIComponent(name);
  } catch {
    // Not encoded as the forwarder does it: keep the raw text.
  }
  const chars = [...name.replace(/\s+/g, " ").trim()];
  if (chars.length === 0) return "unknown app";
  if (chars.length <= MAX_APP_NAME_CHARS) return chars.join("");
  return `${chars.slice(0, MAX_APP_NAME_CHARS - 1).join("")}…`;
}
