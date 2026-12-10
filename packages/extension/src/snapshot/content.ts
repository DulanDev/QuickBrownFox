/**
 * The Snapshot engine's entry in the page. The background page injects this
 * file into a tab's top frame, then calls `qbfSnapshot`. The extension's
 * content scripts share one scope per document, so the Ref registry made here
 * lasts as long as the document, and a new document starts a new one.
 */
import { formatOutline, keepInteractive, limitDepth } from "./outline.ts";
import { RefRegistry } from "./refs.ts";
import { walkDocument } from "./walk.ts";

export interface SnapshotOptions {
  /** Only interactive elements and their labelled ancestors. */
  interactive: boolean;
  /** How many levels to show, if limited. */
  depth?: number;
}

declare global {
  var qbfSnapshot: ((options: SnapshotOptions) => string) | undefined;
}

if (globalThis.qbfSnapshot === undefined) {
  const refs = new RefRegistry();
  globalThis.qbfSnapshot = ({ interactive, depth }) => {
    let outline = walkDocument(document);
    if (interactive) outline = keepInteractive(outline);
    if (depth !== undefined) outline = limitDepth(outline, depth);
    return formatOutline(outline, (element) => refs.refFor(element));
  };
}
