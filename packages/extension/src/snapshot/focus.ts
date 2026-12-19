/**
 * Moving focus so that the page sees it move. While the user isn't in a tab,
 * or is in another app, Firefox moves the focus its script asks for without a
 * word to the page: no `blur`, `focusout`, `focus` or `focusin`. Agent tabs
 * are nearly always in that state, and pages validate, format and save fields
 * on those events. So where Firefox sends none, this module does: the same
 * events, in the same order, as Firefox sends in a tab the user is in.
 */
import { shadowRootOf } from "./rendered.ts";

/**
 * The element whose `focus` this module sent last, if neither its `blur` nor
 * any real focus event followed: the one the page takes to be focused. It can
 * differ from the document's own, which the page may have moved since.
 */
let toldFocused: WeakRef<Element> | undefined;

/** Focuses the element, as `focus()` does, and lets the page know. */
export function moveFocus(element: HTMLElement | SVGElement, options?: FocusOptions): void {
  element.focus(options);
  // An element that can't have focus leaves it where it was.
  if ((element.getRootNode() as Document | ShadowRoot).activeElement === element) tellFocus(element.ownerDocument);
}

/**
 * Lets the page know if it moved focus itself while it handled an action's
 * events, as one that ends an edit on Enter does. Only once an action gave an
 * element focus without the real events: else Firefox sends them itself, or
 * nothing the agent did has focus.
 */
export function followFocus(doc: Document): void {
  if (toldFocused !== undefined) tellFocus(doc);
}

/** Sends the page the events for where focus is now, if it moved without them. */
export function tellFocus(doc: Document): void {
  // The user is in this document: Firefox sent the real events.
  if (doc.hasFocus()) return;
  let now = pageFocus(doc);
  const before = toldFocused?.deref() ?? null;
  if (now === before) return;
  if (before !== null) {
    // While an element loses focus, no other has it yet.
    now?.blur();
    tellBlur(now);
    // If the page gave focus to another element as it lost it, that one keeps it, as in Firefox.
    if (pageFocus(doc) === null) now?.focus({ preventScroll: true });
    now = pageFocus(doc);
  }
  if (now === null) return;
  toldFocused = new WeakRef(now);
  // Once the user comes to the tab, Firefox sends real events, and the page goes by those.
  window.addEventListener("focus", forgetOnceReal, true);
  const from = before === now ? null : before;
  fire(now, "focus", from);
  fire(now, "focusin", from);
}

/**
 * The element whose focus the page is told of, if any has it: not the body,
 * nor a frame's element, which gets no events of its own.
 */
function pageFocus(doc: Document): HTMLElement | SVGElement | null {
  const focused = focusedElement(doc);
  return focused === doc.body || !isFocusable(focused) || holdsFrame(focused) ? null : focused;
}

/** Focus is about to go to another frame: the element the page takes to be focused, if any, loses it. */
export function leaveFocus(doc: Document): void {
  if (toldFocused === undefined || doc.hasFocus()) return;
  const focused = focusedElement(doc);
  if (isFocusable(focused)) focused.blur();
  tellBlur(null);
}

/** Tells the page that the element it takes to be focused lost focus to `to`. One that left the page gets no events. */
function tellBlur(to: Element | null): void {
  const from = toldFocused?.deref();
  toldFocused = undefined;
  if (from === undefined || !from.isConnected) return;
  fire(from, "blur", to);
  fire(from, "focusout", to);
}

function forgetOnceReal(event: FocusEvent): void {
  if (event.isTrusted) toldFocused = undefined;
}

function fire(element: Element, type: "focus" | "focusin" | "blur" | "focusout", relatedTarget: Element | null): void {
  element.dispatchEvent(new FocusEvent(type, { bubbles: type === "focusin" || type === "focusout", composed: true, view: window, relatedTarget }));
}

/** Whether the element is of a kind that has `focus()` and `blur()`. */
export function isFocusable(element: Element | null): element is HTMLElement | SVGElement {
  return element instanceof HTMLElement || element instanceof SVGElement;
}

/** Whether the element holds a frame, whose focus can't be followed from here. */
export function holdsFrame(element: Element | null): boolean {
  return element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement;
}

/** The element that has focus, followed into shadow roots, open or closed; null if none has. */
export function focusedElement(doc: Document): Element | null {
  let focused = doc.activeElement;
  for (let root = focused && shadowRootOf(focused); focused !== null && root?.activeElement; root = shadowRootOf(focused)) focused = root.activeElement;
  return focused;
}
