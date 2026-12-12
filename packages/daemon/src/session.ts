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
  /** For each tab, the document its latest Snapshot came from: the Session's Refs belong to it. */
  private readonly snapshotDocuments = new Map<number, string>();

  constructor(app: string) {
    this.ref = { id: `s-${randomBytes(8).toString("hex")}`, app };
  }

  /** The current tab, or an error telling the agent to open one. */
  requireTab(): number {
    if (this.currentTab === undefined) throw new Error("this Session has no tab yet. Run `goto <url>` first.");
    return this.currentTab;
  }

  /** The Session took a Snapshot of the tab, in this document. */
  tookSnapshot(tabId: number, document: string): void {
    this.snapshotDocuments.set(tabId, document);
  }

  /** The tab is closed: its Refs are gone. */
  forgetTab(tabId: number): void {
    this.snapshotDocuments.delete(tabId);
  }

  /** The document of the Session's latest Snapshot of the tab, if it took one. */
  snapshotDocument(tabId: number): string | undefined {
    return this.snapshotDocuments.get(tabId);
  }
}
