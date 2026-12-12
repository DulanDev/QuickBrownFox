/**
 * The page engine's entry in the page. The background page injects this file
 * into a tab's top frame, then calls `qbfPage`. The extension's content
 * scripts share one scope per document, so the Ref registry made here lasts
 * as long as the document, and a new document starts a new one.
 *
 * Answers are plain objects, so they cross back to the background page as
 * they are; the background page turns a failure into an RPC error.
 */
import { findMatches, formatElementMatch, formatMatch, narrowTo, nodeElements, normalizeQuery } from "./find.ts";
import { describeTarget, type Target } from "@quickbrownfox/protocol";
import { locate, textOf } from "./locate.ts";
import { formatOutline, keepInteractive, limitDepth } from "./outline.ts";
import { RefRegistry } from "./refs.ts";
import { readValue, secretField, type FieldValue } from "./value.ts";
import { nodeOf, walkDocument } from "./walk.ts";

export interface SnapshotOptions {
  /** Only interactive elements and their labelled ancestors. */
  interactive: boolean;
  /** How many levels to show, if limited. */
  depth?: number;
}

/** How many matches a several-matches failure lists. */
export const MAX_MATCHES_LISTED = 10;

/** Why a target names no one element. `target` is the target as the agent wrote it. */
export type TargetFailure =
  | { failed: "gone" | "unknown" | "no-match" | "bad-selector"; target: string }
  /** `matches` are outline lines with Refs from `document`; `count` is how many matched in all. */
  | { failed: "several"; target: string; count: number; matches: string[]; document: string };

export type PageAnswer<T> =
  | { ok: T }
  | TargetFailure
  | { failed: "no-value"; target: string }
  /** `what` says what the secret field is, such as "a card number field". */
  | { failed: "secret"; target: string; what: string };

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
  /** How many elements the target matches. */
  count(target: Target): PageAnswer<number>;
}

declare global {
  var qbfPage: PageEngine | undefined;
}

if (globalThis.qbfPage === undefined) {
  const refs = new RefRegistry();

  /**
   * The elements a target names. Refs belong to the Session that took the
   * Snapshot: without its document, a Ref is unknown to the Session even if
   * another Session got it. A Ref from another document is gone even if this
   * one gave out the same name, and so is one whose element left the page.
   */
  const matches = (target: Target): { elements: Element[] } | TargetFailure => {
    const written = describeTarget(target);
    if (target.kind !== "ref") {
      const elements = locate(document, target);
      return elements === "bad-selector" ? { failed: elements, target: written } : { elements };
    }
    if (target.document === undefined) return { failed: "unknown", target: written };
    if (target.document !== refs.document) return { failed: "gone", target: written };
    const found = refs.lookup(target.ref);
    if (found === "unknown" || found === "gone") return { failed: found, target: written };
    if (!found.element.isConnected) return { failed: "gone", target: written };
    return { elements: [found.element] };
  };

  /** The one element a target names: none or several is a failure. */
  const resolve = (target: Target): { element: Element } | TargetFailure => {
    const found = matches(target);
    if ("failed" in found) return found;
    const [element, ...others] = found.elements;
    const written = describeTarget(target);
    if (element === undefined) return { failed: "no-match", target: written };
    if (others.length === 0) return { element };
    const listed = found.elements.slice(0, MAX_MATCHES_LISTED).map((e) => describeMatch(e, refs));
    return { failed: "several", target: written, count: found.elements.length, matches: listed, document: refs.document };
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
      const written = describeTarget(target);
      if (value === "no-value") return { failed: value, target: written };
      if ("secret" in value) return { failed: "secret", target: written, what: value.secret };
      return { ok: value };
    },
    count(target) {
      const found = matches(target);
      return "failed" in found ? found : { ok: found.elements.length };
    },
  };
}

/** The longest text a match shows when it has no name. */
const MATCH_TEXT_CHARS = 80;

/**
 * One match as an outline line with its Ref, such as `- button "Go" [ref=e3]`.
 * A match with no name shows the start of its text instead.
 */
function describeMatch(element: Element, refs: RefRegistry): string {
  const node = nodeOf(element);
  // A secret field's text is its value: never shown.
  if (node.name === "" && node.value === undefined && secretField(element) === undefined) {
    const text = textOf(element).replace(/\s+/g, " ").trim();
    if (text !== "") node.children = [text.length > MATCH_TEXT_CHARS ? `${text.slice(0, MATCH_TEXT_CHARS - 1)}…` : text];
  }
  return formatOutline([node], (e) => refs.refFor(e));
}

function visibleText(element: Element | null): string {
  if (element === null) return "";
  return element instanceof HTMLElement ? element.innerText : (element.textContent ?? "");
}
