/**
 * The tree as the page renders it, with shadow roots in it: what the
 * Snapshot, locators and `find` walk. Runs in the page.
 *
 * - An element with a shadow root, open or closed, shows the root's
 *   children, not its own. Firefox lets an extension's content script reach
 *   a closed root through `openOrClosedShadowRoot`.
 * - A `<slot>` shows the nodes assigned to it, or its own children (its
 *   fallback) when none are. So slotted content shows once, in its slot.
 * - A host's child that no slot takes is not shown at all.
 * - A secret `<textarea>` shows no children: the text in it is its value.
 */
import { exceptValueTests, matchesAcross, splitSelector, type SelectorTree } from "./css.ts";
import { innerTextOf, SECRET_FIELDS, secretField } from "./secret.ts";

declare global {
  interface Element {
    /** Firefox, in extension code only: the element's shadow root, open or closed. */
    readonly openOrClosedShadowRoot?: ShadowRoot | null;
  }
}

/**
 * Whether content with this `display` runs on with the text around it: an
 * inline element, or one with no box of its own (`contents`, as a slot is).
 */
export function flowsInline(display: string | undefined): boolean {
  return display === "inline" || display === "contents";
}

/** The element's shadow root, open or closed, if it hosts one. */
export function shadowRootOf(element: Element): ShadowRoot | null {
  return element.openOrClosedShadowRoot ?? element.shadowRoot ?? null;
}

/** The nodes the element shows as its children. */
export function renderedChildren(element: Element): Node[] {
  if (secretField(element) !== undefined) return [];
  const root = shadowRootOf(element);
  if (root !== null) return [...root.childNodes];
  if (element instanceof HTMLSlotElement) {
    const assigned = element.assignedNodes();
    if (assigned.length > 0) return assigned;
  }
  return [...element.childNodes];
}

/** The element children the element shows. */
export function renderedElementChildren(element: Element): Element[] {
  return renderedChildren(element).filter((node): node is Element => node.nodeType === Node.ELEMENT_NODE);
}

/**
 * The element that shows this one as its child: a slot for a slotted
 * element, the host for a shadow root's child. Null at the top, and
 * "unrendered" for a host's child that no slot takes.
 */
export function renderedParent(element: Element): Element | null | "unrendered" {
  const parent = element.parentNode;
  if (parent === null) return null;
  if (isShadowRoot(parent)) return parent.host;
  if (parent.nodeType !== Node.ELEMENT_NODE) return null;
  // A slot's own children are its fallback, shown only while nothing is assigned to it.
  if (parent instanceof HTMLSlotElement && parent.assignedNodes().length > 0) return "unrendered";
  const root = shadowRootOf(parent as Element);
  if (root === null) return parent as Element;
  // `assignedSlot` is null for a closed root's slot, so look for the slot that took the element.
  for (const slot of root.querySelectorAll("slot")) {
    if (slot.assignedNodes().includes(element)) return slot;
  }
  return "unrendered";
}

/** The element's parent, or a shadow root child's host: the parent a CSS combinator follows. */
function treeParent(element: Element): Element | null {
  const parent = element.parentNode;
  if (parent !== null && isShadowRoot(parent)) return parent.host;
  return element.parentElement;
}

function isShadowRoot(node: Node): node is ShadowRoot {
  return node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && (node as ShadowRoot).host !== undefined;
}

/**
 * Every element the page renders under `root`, `root` included, in the order
 * it renders them. `enter` decides whether to go into an element's children.
 */
export function renderedElements(root: Element, enter: (element: Element) => boolean = () => true): Element[] {
  const all: Element[] = [];
  const visit = (element: Element) => {
    all.push(element);
    if (!enter(element)) return;
    for (const child of renderedElementChildren(element)) visit(child);
  };
  visit(root);
  return all;
}

/** Puts elements in the order the page renders them. Elements it does not render go last. */
export function renderedOrder(doc: Document): (a: Element, b: Element) => number {
  const order = new Map<Element, number>();
  const root = doc.documentElement;
  if (root !== null) renderedElements(root).forEach((element, index) => order.set(element, index));
  const at = (element: Element) => order.get(element) ?? Number.MAX_SAFE_INTEGER;
  return (a, b) => at(a) - at(b);
}

/**
 * A CSS selector as a matcher that reaches across shadow boundaries, or
 * "bad-selector" if Firefox rejects it, or if it might test a secret field's
 * value unseen. A secret field matches as if it had no value, or an agent
 * could guess the value piece by piece.
 */
export function selectorMatcher(doc: Document, written: string): ((element: Element) => boolean) | "bad-selector" {
  try {
    doc.querySelector(written);
  } catch {
    return "bad-selector";
  }
  const selector = exceptValueTests(written, SECRET_FIELDS);
  if (selector === undefined) return "bad-selector";
  const selectors = splitSelector(selector);
  // A selector this reading cannot split still matches within each tree.
  if (selectors === undefined) return (element) => matchesSafely(element, selector);
  const tree: SelectorTree<Element> = {
    matches: matchesSafely,
    parent: treeParent,
    previous: (element) => element.previousElementSibling,
  };
  return (element) => matchesAcross(element, selectors, tree);
}

/** `element.matches`, false for a compound the browser will not match alone (a pseudo-element). */
function matchesSafely(element: Element, selector: string): boolean {
  try {
    return element.matches(selector);
  } catch {
    return false;
  }
}

/** Elements whose contents are never shown as text. */
const NO_TEXT = new Set(["script", "style", "noscript", "template", "head"]);

/**
 * The text the element shows, as `innerText` gives it, but with shadow
 * roots and slots in it: Firefox's `innerText` leaves shadow content out.
 * Where no shadow root or slot is below an element, its own `innerText` is
 * used (see `innerTextOf`).
 */
export function renderedText(element: Element): string {
  const composed = composedAncestors(element);
  if (composed.size === 0) return innerTextOf(element);
  const text = (at: Element): string => {
    if (!composed.has(at)) return innerTextOf(at);
    const style = at.ownerDocument.defaultView?.getComputedStyle(at);
    const shown = style?.visibility !== "hidden" && style?.visibility !== "collapse";
    let out = "";
    for (const child of renderedChildren(at)) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (shown) out += (child.textContent ?? "").replace(/\s+/g, " ");
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const inner = child as Element;
        if (NO_TEXT.has(inner.localName)) continue;
        const display = inner.ownerDocument.defaultView?.getComputedStyle(inner)?.display;
        if (display === "none") continue;
        out += flowsInline(display) ? text(inner) : `\n${text(inner)}\n`;
      }
    }
    return out;
  };
  return text(element)
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The elements under `root`, `root` included, whose text must be put
 * together from the rendered tree: each shadow host and slot (a slot has no
 * box, so `innerText` would run its blocks together), and every element
 * that holds one.
 */
function composedAncestors(root: Element): Set<Element> {
  const marked = new Set<Element>();
  const mark = (from: Element) => {
    for (let at: Element | null = from; at !== null && !marked.has(at); at = at === root ? null : treeParent(at)) marked.add(at);
  };
  const search = (scope: Element | ShadowRoot) => {
    const all = scope instanceof Element ? [scope, ...scope.querySelectorAll("*")] : [...scope.querySelectorAll("*")];
    for (const element of all) {
      const shadow = shadowRootOf(element);
      if (shadow !== null) {
        mark(element);
        search(shadow);
      } else if (element instanceof HTMLSlotElement) {
        mark(element);
      }
    }
  };
  search(root);
  return marked;
}
