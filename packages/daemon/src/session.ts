/**
 * A Session: one connection from an App. It has its own current tab, and
 * the extension keeps its agent tab group.
 */
import type { SessionRef } from "@quickbrownfox/protocol";
import { randomBytes } from "node:crypto";

export class Session {
  readonly ref: SessionRef;
  /** The tab the Session's commands act on, once it has one. */
  currentTab: number | undefined;

  constructor(app: string) {
    this.ref = { id: `s-${randomBytes(8).toString("hex")}`, app };
  }

  /** The current tab, or an error telling the agent to open one. */
  requireTab(): number {
    if (this.currentTab === undefined) throw new Error("this Session has no tab yet. Run `goto <url>` first.");
    return this.currentTab;
  }
}
