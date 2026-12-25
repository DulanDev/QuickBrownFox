import type { ConsentView, ReadAnySite } from "./consent.ts";
import type { LinkStatus } from "./daemon-link.ts";
import type { ConsentLevel } from "./policy.ts";

/** What the popup asks the background page. */
export type PopupRequest =
  | { type: "status" }
  | { type: "pair"; code: string }
  | { type: "unpair" }
  /** The user saved this port, as typed. The background page checks it. */
  | { type: "set-port"; port: string }
  | { type: "reset-port" }
  | { type: "consent" }
  | { type: "allow-read"; site: string }
  | { type: "allow-interact"; site: string; duration: "always" }
  /** `shown` is the ids of the Sessions the request named: the grant covers no other. */
  | { type: "allow-interact"; site: string; duration: "session"; shown: string[] }
  | { type: "deny"; site: string; level?: ConsentLevel }
  /** Revoking Read revokes Interact too. With `session`, only that Session's Interact grant. */
  | { type: "revoke"; site: string; level?: ConsentLevel; session?: string }
  | { type: "block"; input: string }
  | { type: "unblock"; site: string }
  /** Make a Site the popup shows read-only (ADR 0015). */
  | { type: "make-read-only"; site: string }
  /** The same for a Site the user typed. */
  | { type: "make-typed-read-only"; input: string }
  | { type: "lift-read-only"; site: string }
  | { type: "read-any-site"; mode: ReadAnySite }
  /** The user turned Interaction on or off (ADR 0015). */
  | { type: "set-interaction"; on: boolean }
  /** The user turned a step's wait for their answer on or off. */
  | { type: "set-waits"; on: boolean }
  | { type: "audit" }
  | { type: "data-consent" }
  | { type: "stop-state" }
  | { type: "stop" }
  | { type: "resume" }
  | { type: "eval-state" }
  /** The user turned `eval` on, past its warning, or off. */
  | { type: "set-eval"; on: boolean }
  | { type: "leftovers" }
  /** `shown` is the ids of the tabs the button spoke of: no other tab is closed. */
  | { type: "close-leftovers"; shown: number[] };

/** What the background page tells an open popup. */
export type PopupNotice =
  | { type: "status-changed"; status: LinkStatus }
  | { type: "consent-changed"; consent: ConsentView }
  | { type: "audit-changed" }
  | { type: "stop-changed"; stopped: boolean }
  | { type: "eval-changed"; on: boolean }
  | { type: "data-consent-changed"; given: boolean }
  | { type: "leftovers-changed" };
