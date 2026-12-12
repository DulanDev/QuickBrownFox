/**
 * Locator resolution: the elements a locator target matches, in document
 * order. Runs in the page. Roles, names and labels come from the Snapshot's
 * own walk, so a locator built from a Snapshot line finds that line's
 * element, and hidden elements never match. Like the Snapshot, locators
 * reach into shadow roots, open and closed, and a CSS selector's
 * combinators reach across shadow boundaries (see `css.ts`).
 */
import type { LocatorTarget } from "@quickbrownfox/protocol";
import { textMatches } from "./match.ts";
import type { OutlineChild, OutlineNode } from "./outline.ts";
import { renderedChildren, renderedElements, selectorMatcher } from "./rendered.ts";
import { hidesContents, isInvisible, isShown, walkDocument } from "./walk.ts";

/** The elements the locator matches, or "bad-selector" for CSS that Firefox rejects. */
export function locate(doc: Document, target: LocatorTarget): Element[] | "bad-selector" {
  switch (target.kind) {
    case "css": {
      const matches = selectorMatcher(doc, target.selector);
      if (matches === "bad-selector") return matches;
      const root = doc.documentElement;
      if (root === null) return [];
      // The walk goes only where the page shows content, so what it reaches is shown unless invisible itself.
      return renderedElements(root, (element) => !hidesContents(element)).filter(
        (element) => !hidesContents(element) && !isInvisible(element) && matches(element),
      );
    }
    case "text":
      return byText(doc, target.text, target.exact === true);
    case "role":
      return nodes(doc)
        .filter((n) => n.role === target.role && (target.name === undefined || textMatches(n.name, target.name, target.exact)))
        .map((n) => n.element);
    case "label":
      return nodes(doc)
        .filter((n) => isLabelled(n.element) && textMatches(n.name, target.text, target.exact))
        .map((n) => n.element);
    case "placeholder":
      return nodes(doc)
        .filter((n) => n.element.hasAttribute("placeholder") && textMatches(n.element.getAttribute("placeholder")!, target.text, target.exact))
        .map((n) => n.element);
  }
}

/** Every node of the Snapshot outline, in document order. */
function nodes(doc: Document): OutlineNode[] {
  const all: OutlineNode[] = [];
  const add = (children: readonly OutlineChild[]) => {
    for (const child of children) {
      if (typeof child === "string") continue;
      all.push(child);
      add(child.children);
    }
  };
  add(walkDocument(doc));
  return all;
}

/** An element named by a label of its own: a `<label>`, `aria-label` or `aria-labelledby`. */
function isLabelled(element: Element): boolean {
  const labels = (element as Partial<HTMLInputElement>).labels;
  return (labels?.length ?? 0) > 0 || element.hasAttribute("aria-label") || element.hasAttribute("aria-labelledby");
}

/** Inputs whose value is their text, as a button's text is. */
const BUTTON_INPUTS = new Set(["button", "submit", "reset"]);

/**
 * The innermost shown elements whose shown text holds `wanted`: an element
 * matches only if none of its children does, so a match is never the page
 * around it. Text inside hidden elements counts for nothing, not even for the
 * elements around them.
 */
function byText(doc: Document, wanted: string, exact: boolean): Element[] {
  const found: Element[] = [];
  /** The element's shown text, and whether it or an element inside it matched. */
  const visit = (element: Element): { text: string; matched: boolean } => {
    if (hidesContents(element)) return { text: "", matched: false };
    const invisible = isInvisible(element);
    let text = "";
    let matched = false;
    if (element instanceof HTMLInputElement) {
      text = BUTTON_INPUTS.has(element.type) && !invisible ? element.value : "";
    } else if (!(element instanceof HTMLTextAreaElement)) {
      for (const child of renderedChildren(element)) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (!invisible) text += child.textContent ?? "";
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const inner = visit(child as Element);
          matched ||= inner.matched;
          // A block's text does not run into the text around it.
          const display = doc.defaultView?.getComputedStyle(child as Element)?.display ?? "inline";
          text += display === "inline" || display === "contents" ? inner.text : ` ${inner.text} `;
        }
      }
    }
    if (matched) return { text, matched };
    if (invisible || !textMatches(text, wanted, exact)) return { text, matched: false };
    // Matches never nest, so post-order puts them in document order.
    found.push(element);
    return { text, matched: true };
  };
  const root = doc.body ?? doc.documentElement;
  if (root && isShown(root)) visit(root);
  return found;
}

/** The text an element shows. */
export function textOf(element: Element): string {
  if (element instanceof HTMLInputElement && BUTTON_INPUTS.has(element.type)) return element.value;
  return element instanceof HTMLElement ? element.innerText : (element.textContent ?? "");
}
