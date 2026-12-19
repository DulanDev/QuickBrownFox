/**
 * The extension link: how the extension and the Daemon greet each other,
 * pair, and then sign every message.
 *
 * 1. The extension sends `hello` with its profile id, a fresh nonce, and
 *    whether it holds a Pairing key.
 * 2. The Daemon answers `refused` (another Firefox profile has the link) and
 *    closes, or `welcome` with its own nonce and whether the link is paired.
 *    While the paired profile is away, another one is welcome too: `replaces`
 *    then says that a good code replaces that profile's Pairing.
 * 3. On a paired link every later message is a `signed` envelope. The Daemon
 *    calls the extension at once: the answer, signed, proves that it is the
 *    paired profile, and only then does the link carry agents' calls. On an
 *    unpaired link only `pair` (the code the user typed) and its answer,
 *    `paired` or `pair-failed`, may pass. A good code turns the same link
 *    into a paired one.
 *
 * These first messages are plain JSON. Nothing in them can make either side
 * act: they only carry what is needed to pair or to start signing.
 */

/** How many digits a Pairing code has. */
export const PAIRING_CODE_DIGITS = 6;

export interface Hello {
  type: "hello";
  /** A random id the extension keeps for its Firefox profile. */
  profileId: string;
  nonce: string;
  /** The extension holds a Pairing key and wants to sign with it. */
  hasKey: boolean;
  /**
   * Nothing, for a program that isn't the Daemon: Browser Control MCP's server,
   * on the same first port, crashes on a message without a payload.
   */
  payload?: null;
}

export interface Welcome {
  type: "welcome";
  nonce: string;
  /** Both sides hold the key: everything from now on is signed. */
  paired: boolean;
  /** Another Firefox profile, not connected now, is paired: a good code replaces that Pairing. */
  replaces?: boolean;
}

export interface Refused {
  type: "refused";
  reason: string;
}

export interface Pair {
  type: "pair";
  code: string;
}

export interface Paired {
  type: "paired";
  /** The new Pairing key, hex. */
  key: string;
}

export interface PairFailed {
  type: "pair-failed";
  reason: string;
}

export type LinkMessage = Hello | Welcome | Refused | Pair | Paired | PairFailed;

/** WebSocket close code the Daemon uses when it refuses a second Firefox profile. */
export const CLOSE_REFUSED = 4000;
/** WebSocket close code either side uses after a message that was not correctly signed. */
export const CLOSE_BAD_SIGNATURE = 4001;

export function isLinkMessage<T extends LinkMessage["type"]>(
  message: unknown,
  type: T,
): message is Extract<LinkMessage, { type: T }> {
  return typeof message === "object" && message !== null && (message as { type?: unknown }).type === type;
}

/** The id both sides sign under for one connection: both nonces, so neither side can replay an old link. */
export function channelId(extensionNonce: string, daemonNonce: string): string {
  return `${extensionNonce}.${daemonNonce}`;
}

/** A random hex string of `bytes` bytes. */
export function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Methods the Daemon answers for the extension, over a paired link. */
export const LinkMethods = {
  /** The user un-paired in the popup: forget the Pairing key. */
  unpair: "link.unpair",
  /**
   * Which port the Daemon listens on, as a DaemonPort. An extension that looks on a list of
   * ports asks it: only the Daemon it is paired with can sign an answer, and the port in it
   * shows whether a program in between passed it on. A Daemon older than 0.2.1 doesn't know it.
   */
  port: "link.port",
} as const;

export interface DaemonPort {
  port: number;
}
