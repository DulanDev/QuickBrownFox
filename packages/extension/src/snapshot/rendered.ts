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
 */
import { matchesAcross, splitSelector, type SelectorTree } from "./css.ts";

declare global {
  interface Element {
    /** Firefox, in extension code only: the element's shadow root, open or closed. */
    readonly openOrClosedShadowRoot?: ShadowRoot | null;
  }
}

/** The element's shadow root, open or closed, if it hosts one. */
export function shadowRootOf(element: Element): ShadowRoot | null {
  return element.openOrClosedShadowRoot ?? element.shadowRoot ?? null;
}

/** The nodes the element shows as its children. */
export function renderedChildren(element: Element): Node[] {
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
 * "bad-selector" if Firefox rejects it.
 */
export function selectorMatcher(doc: Document, selector: string): ((element: Element) => boolean) | "bad-selector" {
  try {
    doc.querySelector(selector);
  } catch {
    return "bad-selector";
  }
  const steps = splitSelector(selector);
  // A selector this reading cannot split still matches within each tree.
  if (steps === undefined) return (element) => matchesSafely(element, selector);
  const tree: SelectorTree<Element> = {
    matches: matchesSafely,
    parent: treeParent,
    previous: (element) => element.previousElementSibling,
  };
  return (element) => matchesAcross(element, steps, tree);
}

/** `element.matches`, false for a compound the browser will not match alone (a pseudo-element). */
function matchesSafely(element: Element, selector: string): boolean {
  try {
    return element.matches(selector);
  } catch {
    return false;
  }
}
