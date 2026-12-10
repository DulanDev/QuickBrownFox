import type { LinkStatus } from "./daemon-link.ts";

/** What the popup asks the background page. */
export type PopupRequest = { type: "status" } | { type: "pair"; code: string } | { type: "unpair" };

/** What the background page tells an open popup. */
export interface StatusChanged {
  type: "status-changed";
  status: LinkStatus;
}
