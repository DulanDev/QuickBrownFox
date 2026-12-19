/**
 * `find`: the visible elements whose accessible name or text holds some
 * text, each written as its Snapshot outline line with a Ref.
 *
 * It searches the Snapshot's own outline, so it sees what a Snapshot sees
 * and nothing hidden. The innermost match wins: a heading is found, not the
 * section around it. Text that sits loose in a container (a `<div>` the
 * outline leaves out) is narrowed to the innermost element holding it, so
 * that its Ref points near the words rather than at the whole `main`.
 *
 * The matching is pure, so it can be tested without a page; `narrowTo` is
 * the DOM half of narrowing.
 */
import { formatOutline, repeatsContent, type OutlineChild, type OutlineNode } from "./outline.ts";
import { flowsInline, renderedChildren, renderedElementChildren } from "./rendered.ts";

/** A node of the outline, or an element the outline leaves out that holds the text. */
export type FindMatch<E> = { node: OutlineNode<E> } | { element: E };

/** The longest text a match's line shows. */
export const MAX_MATCH_TEXT = 200;

/** Text as `find` compares it: lower case, with runs of white space made one space. */
export function normalizeQuery(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Every match for `query` (already normalized) in the outline, innermost
 * first. `root` is the element the outline was walked from. `narrow` gives
 * the innermost elements under a container that hold the text outside its
 * child nodes, or none if the container itself is the narrowest.
 */
export function findMatches<E>(
  outline: readonly OutlineChild<E>[],
  root: E,
  query: string,
  narrow: (container: E) => E[],
): FindMatch<E>[] {
  const holds = (text: string) => normalizeQuery(text).includes(query);

  /** Matches among a node's children: in child nodes, and in its loose text. */
  const searchIn = (children: readonly OutlineChild<E>[], container: E): FindMatch<E>[] => {
    const inNodes = children.flatMap((child) => (typeof child === "string" ? [] : searchNode(child)));
    const inText = children.some((child) => typeof child === "string" && holds(child));
    return inText ? [...inNodes, ...narrow(container).map((element) => ({ element }))] : inNodes;
  };

  /** A node's matches: those inside it, or else the node itself if its name or text holds the query. */
  const searchNode = (node: OutlineNode<E>): FindMatch<E>[] => {
    const inner = searchIn(node.children, node.element);
    if (inner.length > 0) return inner;
    if (holds(node.name)) return [{ node }];
    if (!holds(outlineText(node.children))) return [];
    // The text runs across child nodes: narrow it if it sits in a smaller element.
    const narrowed = node.children.some((child) => typeof child !== "string") ? narrow(node.element) : [];
    return narrowed.length > 0 ? narrowed.map((element) => ({ element })) : [{ node }];
  };

  const inner = searchIn(outline, root);
  if (inner.length > 0 || !holds(outlineText(outline))) return inner;
  const narrowed = narrow(root);
  return (narrowed.length > 0 ? narrowed : [root]).map((element) => ({ element }));
}

/**
 * The text of an outline, on one line: its text runs, and each node's
 * text, or its name if it shows none. Nodes are kept apart by a space, so
 * that a heading's last word never runs into the next paragraph's first.
 */
export function outlineText<E>(children: readonly OutlineChild<E>[]): string {
  const parts = children.map((child) => {
    if (typeof child === "string") return child;
    return child.children.length > 0 ? ` ${outlineText(child.children)} ` : ` ${child.name} `;
  });
  return parts.join("").replace(/\s+/g, " ").trim();
}

/**
 * A node's line, as the Snapshot writes it, with a Ref even where the
 * Snapshot gives none (a heading, a paragraph), and its text flattened onto
 * the line in place of its children's lines.
 */
export function formatMatch<E>(node: OutlineNode<E>, refFor: (element: E) => string): string {
  const text = shorten(outlineText(node.children));
  // A name that only repeats the text (a table row's) gives way to the text.
  const name = repeatsContent(node) ? "" : node.name;
  const children = node.value === undefined && text !== "" && text !== name ? [text] : [];
  return formatOutline([{ ...node, name, interactive: true, children }], refFor);
}

/** The line for an element the outline leaves out: a `generic` with its text. */
export function formatElementMatch<E>(element: E, text: string, refFor: (element: E) => string): string {
  const shown = shorten(text.replace(/\s+/g, " ").trim());
  return formatOutline([{ role: "generic", name: "", props: [], interactive: true, element, children: shown ? [shown] : [] }], refFor);
}

/** Text cut at MAX_MATCH_TEXT characters, with "…" where it was cut. */
function shorten(text: string): string {
  if (text.length <= MAX_MATCH_TEXT) return text;
  return `${text.slice(0, MAX_MATCH_TEXT).trimEnd()}…`;
}

/** Elements whose contents are never page content, as the page walk skips them. */
const SKIPPED = new Set(["script", "style", "noscript", "template", "head", "iframe", "frame", "object", "embed"]);

/**
 * The DOM half of narrowing: under `container`, the innermost shown block
 * elements whose own text holds `query`. Own text leaves out the elements
 * of outline nodes (`nodes`): what those hold was searched already. Inline
 * elements (a `<strong>`, a `<span>`) are part of the text around them, so
 * they are never a match of their own.
 */
export function narrowTo(container: Element, query: string, nodes: ReadonlySet<Element>): Element[] {
  const found: Element[] = [];
  for (const child of renderedElementChildren(container)) {
    if (nodes.has(child) || !isShown(child)) continue;
    const display = child.ownerDocument.defaultView?.getComputedStyle(child).display;
    if (flowsInline(display)) continue;
    if (!normalizeQuery(ownText(child, nodes)).includes(query)) continue;
    const inner = narrowTo(child, query, nodes);
    found.push(...(inner.length > 0 ? inner : [child]));
  }
  return found;
}

/** An element's shown text, leaving out the elements of outline nodes. */
function ownText(element: Element, nodes: ReadonlySet<Element>): string {
  let text = "";
  for (const child of renderedChildren(element)) {
    if (child.nodeType === 3) text += child.textContent ?? "";
    else if (child.nodeType === 1 && !nodes.has(child as Element) && isShown(child as Element)) {
      text += ` ${ownText(child as Element, nodes)} `;
    }
  }
  return text;
}

/** Shown on the page, by the rules the page walk uses to leave content out. */
function isShown(element: Element): boolean {
  if (SKIPPED.has(element.localName) || element.getAttribute("aria-hidden") === "true") return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return style !== undefined && style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse";
}

/** The element of every node in the outline. */
export function nodeElements<E>(outline: readonly OutlineChild<E>[], into = new Set<E>()): Set<E> {
  for (const child of outline) {
    if (typeof child === "string") continue;
    into.add(child.element);
    nodeElements(child.children, into);
  }
  return into;
}
