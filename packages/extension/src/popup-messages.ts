import type { ConsentView, ReadAnySite } from "./consent.ts";
import type { LinkStatus } from "./daemon-link.ts";

/** What the popup asks the background page. */
export type PopupRequest =
  | { type: "status" }
  | { type: "pair"; code: string }
  | { type: "unpair" }
  | { type: "consent" }
  | { type: "allow-read"; site: string }
  | { type: "deny"; site: string }
  | { type: "revoke"; site: string }
  | { type: "block"; input: string }
  | { type: "unblock"; site: string }
  | { type: "read-any-site"; mode: ReadAnySite }
  | { type: "audit" }
  | { type: "stop-state" }
  | { type: "stop" }
  | { type: "resume" };

/** What the background page tells an open popup. */
export type PopupNotice =
  | { type: "status-changed"; status: LinkStatus }
  | { type: "consent-changed"; consent: ConsentView }
  | { type: "audit-changed" }
  | { type: "stop-changed"; stopped: boolean };
