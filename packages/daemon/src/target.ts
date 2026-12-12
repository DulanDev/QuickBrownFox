/**
 * Targets: how an agent names one element in a command, such as the Ref
 * `e12` from a Snapshot. The parser checks a target before any step runs
 * (ADR 0004); at run time it becomes the `Target` the extension looks up.
 */
import { isRef, type Target } from "@quickbrownfox/protocol";
import { ParseError } from "./parse.ts";
import type { Session } from "./session.ts";

/** What `help` says about targets. */
export const TARGETS_HELP =
  "Targets:\n" +
  "  e12  the element with that Ref, from the latest snapshot of the current tab. A Ref is good only\n" +
  '       on the page that gave it: once its element is removed, or the tab goes to another page,\n' +
  '       it fails with "e12 is gone; take a new snapshot". It never falls back to another element.\n' +
  "f1e3 a Ref inside an iframe: f1 names the frame. It is gone once that frame loads another page\n" +
  "       or reloads, while the rest of the page's Refs keep working.";

/** Rejects a word that is not a target, before any step runs. */
export function checkTarget(command: string, word: string): void {
  if (!isRef(word)) {
    throw new ParseError(
      `${command}: "${word}" is not a target: name an element by its Ref, such as e12, from a snapshot. ` +
        `Run \`help ${command}\` for usage.`,
    );
  }
}

/** The target a checked word names, for the Session's current tab. */
export function toTarget(session: Session, tabId: number, word: string): Target {
  const frame = /^f\d+/.exec(word)?.[0];
  const document = session.snapshotDocument(tabId, frame);
  return { kind: "ref", ref: word, ...(document !== undefined ? { document } : {}) };
}
