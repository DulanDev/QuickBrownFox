/**
 * An audit log entry, and how the popup words it. Kept apart from audit.ts so
 * the popup needs none of the background page's code.
 */
import { ErrorCodes, type ErrorCode } from "@quickbrownfox/protocol";

export interface AuditEntry {
  /** When the call arrived, in ms since the epoch. */
  time: number;
  app: string;
  /** The Session's id. */
  session: string;
  /** The command, in the words of the `browser` tool, without any typed text. */
  command: string;
  /** The Site the call was about, if it was about one. */
  site?: string;
  /** `ok`, or the error the call failed with. */
  result: { ok: true } | { ok: false; code: ErrorCode; reason: string };
}

/** What the popup asks for: the newest entries, newest first, and how many the log holds. */
export interface AuditView {
  entries: AuditEntry[];
  total: number;
}

/** Error codes that mean the extension refused the call, rather than failed at it. */
const REFUSALS: readonly ErrorCode[] = [
  ErrorCodes.refused,
  ErrorCodes.noConsent,
  ErrorCodes.denied,
  ErrorCodes.blocked,
  ErrorCodes.notAgentTab,
  ErrorCodes.stopped,
  ErrorCodes.interactionOff,
  ErrorCodes.readOnly,
];

/**
 * An entry's result in words: `ok`, `refused: why` or `failed: why`. Some
 * refusal messages already start with "refused: ", so it is not doubled.
 */
export function describeResult(result: AuditEntry["result"]): string {
  if (result.ok) return "ok";
  if (REFUSALS.includes(result.code)) return `refused: ${result.reason.replace(/^refused: /, "")}`;
  return `failed: ${result.reason}`;
}
