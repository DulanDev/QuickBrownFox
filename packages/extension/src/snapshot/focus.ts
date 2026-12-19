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
let told: WeakRef<Element> | undefined;

/** Focuses the element, as `focus()` does, and lets the page know. */
export function moveFocus(element: HTMLElement | SVGElement, options?: FocusOptions): void {
  element.focus(options);
  tellFocus(element.ownerDocument);
}

/** Sends the page the events for where focus is now, if it moved without them. */
export function tellFocus(doc: Document): void {
  // The user is in this document: Firefox sent the real events.
  if (doc.hasFocus()) return;
  const focused = focusedElement(doc);
  // A frame's element gets no events of its own, nor does the page when nothing in it has focus.
  const now = focused === doc.body || !(focused instanceof HTMLElement || focused instanceof SVGElement) || holdsFrame(focused) ? null : focused;
  const before = told?.deref() ?? null;
  if (now === before) return;
  if (before !== null) {
    // While an element loses focus, no other has it yet.
    now?.blur();
    tellBlur(now);
  }
  if (now === null) return;
  now.focus({ preventScroll: true });
  told = new WeakRef(now);
  // Once the user comes to the tab, Firefox sends real events, and the page goes by those.
  window.addEventListener("focus", forgetOnceReal, true);
  fire(now, "focus", before);
  fire(now, "focusin", before);
}

/** Focus went to another frame: the element the page takes to be focused, if any, loses it. */
export function leaveFocus(doc: Document): void {
  if (told === undefined || doc.hasFocus()) return;
  const focused = focusedElement(doc);
  if (focused instanceof HTMLElement || focused instanceof SVGElement) focused.blur();
  tellBlur(null);
}

/** Tells the page that the element it takes to be focused lost focus to `to`. One that left the page gets no events. */
function tellBlur(to: Element | null): void {
  const from = told?.deref();
  told = undefined;
  if (from === undefined || !from.isConnected) return;
  fire(from, "blur", to);
  fire(from, "focusout", to);
}

function forgetOnceReal(event: FocusEvent): void {
  if (event.isTrusted) told = undefined;
}

function fire(element: Element, type: "focus" | "focusin" | "blur" | "focusout", relatedTarget: Element | null): void {
  element.dispatchEvent(new FocusEvent(type, { bubbles: type === "focusin" || type === "focusout", composed: true, view: window, relatedTarget }));
}

function holdsFrame(element: Element): boolean {
  return element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement;
}

/** The element that has focus, followed into shadow roots, open or closed; null if none has. */
export function focusedElement(doc: Document): Element | null {
  let focused = doc.activeElement;
  for (let root = focused && shadowRootOf(focused); focused !== null && root?.activeElement; root = shadowRootOf(focused)) focused = root.activeElement;
  return focused;
}
