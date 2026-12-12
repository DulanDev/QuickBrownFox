/**
 * The page engine's entry in the page. The background page injects this file
 * into a tab's top frame, then calls `qbfPage`. The extension's content
 * scripts share one scope per document, so the Ref registry made here lasts
 * as long as the document, and a new document starts a new one.
 *
 * Answers are plain objects, so they cross back to the background page as
 * they are; the background page turns a failure into an RPC error.
 */
import type { Target } from "@quickbrownfox/protocol";
import { findMatches, formatElementMatch, formatMatch, narrowTo, nodeElements, normalizeQuery } from "./find.ts";
import { formatOutline, keepInteractive, limitDepth } from "./outline.ts";
import { RefRegistry } from "./refs.ts";
import { readValue, type FieldValue } from "./value.ts";
import { walkDocument } from "./walk.ts";

export interface SnapshotOptions {
  /** Only interactive elements and their labelled ancestors. */
  interactive: boolean;
  /** How many levels to show, if limited. */
  depth?: number;
}

/** Why a target names no element. */
export type TargetFailure = { failed: "gone" | "unknown"; ref: string };

export type PageAnswer<T> =
  | { ok: T }
  | TargetFailure
  | { failed: "no-value"; ref: string }
  /** `what` says what the secret field is, such as "a card number field". */
  | { failed: "secret"; ref: string; what: string };

export interface FindOptions {
  /** The text to look for. */
  query: string;
  /** How many matches to write out: the rest are only counted, and get no Ref. */
  max: number;
}

export interface PageEngine {
  snapshot(options: SnapshotOptions): { text: string; document: string };
  /** The first `max` matches for the text, as outline lines with Refs, and how many there are in all. */
  find(options: FindOptions): { lines: string[]; total: number; document: string };
  /** The visible text of the target, or of the whole page. */
  text(target?: Target): PageAnswer<string>;
  value(target: Target): PageAnswer<FieldValue>;
}

declare global {
  var qbfPage: PageEngine | undefined;
}

if (globalThis.qbfPage === undefined) {
  const refs = new RefRegistry();

  /**
   * The element a target names. Refs belong to the Session that took the
   * Snapshot: without its document, a Ref is unknown to the Session even if
   * another Session got it. A Ref from another document is gone even if this
   * one gave out the same name, and so is one whose element left the page.
   */
  const resolve = (target: Target): { element: Element } | TargetFailure => {
    if (target.document === undefined) return { failed: "unknown", ref: target.ref };
    if (target.document !== refs.document) return { failed: "gone", ref: target.ref };
    const found = refs.lookup(target.ref);
    if (found === "unknown" || found === "gone") return { failed: found, ref: target.ref };
    if (!found.element.isConnected) return { failed: "gone", ref: target.ref };
    return found;
  };

  globalThis.qbfPage = {
    snapshot({ interactive, depth }) {
      let outline = walkDocument(document);
      if (interactive) outline = keepInteractive(outline);
      if (depth !== undefined) outline = limitDepth(outline, depth);
      return { text: formatOutline(outline, (element) => refs.refFor(element)), document: refs.document };
    },
    find({ query, max }) {
      const outline = walkDocument(document);
      const root = document.body ?? document.documentElement;
      const wanted = normalizeQuery(query);
      const nodes = nodeElements(outline);
      const matches = findMatches(outline, root, wanted, (container) => narrowTo(container, wanted, nodes));
      // Narrowed elements are found after the nodes beside them: put them all in page order.
      const at = (match: (typeof matches)[number]) => ("node" in match ? match.node.element : match.element);
      matches.sort((a, b) => (at(a).compareDocumentPosition(at(b)) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      const refFor = (element: Element) => refs.refFor(element);
      const lines = matches
        .slice(0, max)
        .map((match) => ("node" in match ? formatMatch(match.node, refFor) : formatElementMatch(match.element, visibleText(match.element), refFor)));
      return { lines, total: matches.length, document: refs.document };
    },
    text(target) {
      if (target === undefined) return { ok: visibleText(document.body ?? document.documentElement) };
      const found = resolve(target);
      return "failed" in found ? found : { ok: visibleText(found.element) };
    },
    value(target) {
      const found = resolve(target);
      if ("failed" in found) return found;
      const value = readValue(found.element);
      if (value === "no-value") return { failed: value, ref: target.ref };
      if ("secret" in value) return { failed: "secret", ref: target.ref, what: value.secret };
      return { ok: value };
    },
  };
}

function visibleText(element: Element | null): string {
  if (element === null) return "";
  return element instanceof HTMLElement ? element.innerText : (element.textContent ?? "");
}
