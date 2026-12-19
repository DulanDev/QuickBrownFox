/**
 * Synthetic keys. The page gets the events a key press makes, but since they
 * are untrusted the browser does none of the key's default actions: where a
 * user would expect one, such as Enter submitting a form or Tab moving focus,
 * the engine does it, unless the page cancels the keydown.
 */
import { parseKey, type KeyPress } from "@quickbrownfox/protocol";
import { isVisible } from "./actions.ts";
import { renderedElements, shadowRootOf } from "./rendered.ts";
import { deleteAtCaret, editingHost, insertAtCaret, moveCaret, selectAll, textField } from "./editing.ts";

export const ENTER: KeyPress = parseKey("Enter")!;

/** Why pressing Enter in a field submitted nothing, though the field is in a form. */
export type NotSubmitted = { failed: "not-submitted"; why: "no-button" | "button-disabled" };

export interface PressOptions {
  /**
   * Enter submits the element's form whatever it is, without typing a new
   * line, as `fill --submit` wants. Otherwise Enter does what it does in the
   * element: submits from a text input, adds a line in a textarea or editor.
   */
  enterSubmits: boolean;
}

/** Input types that block implicit submission when a form without a submit button has more than one of them. */
const BLOCKS_IMPLICIT_SUBMISSION = new Set([
  "text", "search", "url", "tel", "email", "password", "date", "month", "week", "time", "datetime-local", "number",
]);

/**
 * Presses the key on the element: keydown, keypress for a key that types a
 * character or Enter, then the key's default action unless the page
 * cancelled either, then keyup, on the element focused by then.
 */
export function pressKey(element: Element, press: KeyPress, options: PressOptions): NotSubmitted | undefined {
  const doc = element.ownerDocument;
  const init: KeyboardEventInit = {
    key: press.key,
    code: press.code,
    keyCode: press.keyCode,
    which: press.keyCode,
    ctrlKey: press.ctrl,
    shiftKey: press.shift,
    altKey: press.alt,
    metaKey: press.meta,
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
  };
  let proceed = element.dispatchEvent(new KeyboardEvent("keydown", init));
  const types = (isCharacter(press) && !press.ctrl && !press.meta && !press.alt) || press.key === "Enter";
  if (proceed && types) {
    const charCode = press.key === "Enter" ? 13 : press.key.codePointAt(0)!;
    proceed = element.dispatchEvent(new KeyboardEvent("keypress", { ...init, keyCode: charCode, which: charCode, charCode }));
  }
  const failed = proceed ? defaultAction(element, press, options) : undefined;
  // A key that moved focus is released over the element that has it now.
  const focused = focusedElement(doc);
  const released = focused !== null && focused !== doc.body ? focused : element;
  released.dispatchEvent(new KeyboardEvent("keyup", init));
  if (proceed && press.key === " " && !press.ctrl && !press.meta && !press.alt && activatesOnSpace(element)) (element as HTMLElement).click();
  return failed;
}

/** A key that types one character, such as `a` or Space. */
function isCharacter(press: KeyPress): boolean {
  return [...press.key].length === 1;
}

/** What the key does in the element, as the browser would for a trusted press. */
function defaultAction(element: Element, press: KeyPress, options: PressOptions): NotSubmitted | undefined {
  const field = textField(element);
  const editable = field ?? editingHost(element);
  const command = press.ctrl || press.meta;
  if (press.key === "Tab" && !command && !press.alt) {
    moveFocus(element.ownerDocument, press.shift ? -1 : 1);
    return undefined;
  }
  if (press.key === "Enter" && !command && !press.alt) {
    if (options.enterSubmits || (field instanceof HTMLInputElement)) return submitImplicitly(element);
    if (editable !== undefined) insertAtCaret(editable, "\n", "insertLineBreak");
    else if (activatesOnEnter(element)) (element as HTMLElement).click();
    return undefined;
  }
  if (editable === undefined || (field?.readOnly ?? false)) return undefined;
  if (command && !press.alt && press.key.toLowerCase() === "a") selectAll(editable);
  else if (command || press.alt) return undefined;
  else if (press.key === "Backspace" || press.key === "Delete") deleteAtCaret(editable, press.key === "Backspace");
  else if (field !== undefined && CARET_MOVES[press.key] !== undefined) moveCaret(field, CARET_MOVES[press.key]!);
  // Shift makes a letter a capital, as on any layout.
  else if (isCharacter(press)) insertAtCaret(editable, press.shift ? press.key.toUpperCase() : press.key);
  return undefined;
}

/** Keys that move the caret in a field, and where to. */
const CARET_MOVES: Record<string, "left" | "right" | "start" | "end"> = { ArrowLeft: "left", ArrowRight: "right", Home: "start", End: "end" };

/** A link or button, which Enter activates. */
function activatesOnEnter(element: Element): boolean {
  return element.matches("a[href], area[href], button, input[type=submit], input[type=reset], input[type=button], input[type=image], summary");
}

/** A button, checkbox or radio, which Space activates when it is released. */
function activatesOnSpace(element: Element): boolean {
  return element.matches("button, input[type=submit], input[type=reset], input[type=button], input[type=checkbox], input[type=radio], summary");
}

/** Elements that may be in the tab order. */
const TABBABLE = "a[href], area[href], button, input:not([type=hidden]), select, textarea, iframe, summary, [tabindex], [contenteditable]:not([contenteditable='false'])";

/**
 * The document's tab order: elements with a positive tabindex first, by
 * tabindex, then the rest in document order. Disabled, hidden and inert
 * elements, and those with a negative tabindex, are left out, and so is each
 * radio of a group but its checked one, or its first.
 */
function tabOrder(doc: Document): HTMLElement[] {
  // Inside shadow roots too, open or closed, in the order the page renders.
  const candidates = renderedElements(doc.documentElement).filter(
    (e): e is HTMLElement =>
      e instanceof HTMLElement && e.matches(TABBABLE) && e.tabIndex >= 0 && !e.matches(":disabled") && e.closest("[inert]") === null && isVisible(e),
  );
  // A radio group is its form's (or the page's) radios of one name.
  const groups = new Map<HTMLFormElement | null, Map<string, HTMLInputElement>>();
  for (const e of candidates) {
    if (!(e instanceof HTMLInputElement) || e.type !== "radio" || e.name === "") continue;
    const group = groups.get(e.form) ?? new Map<string, HTMLInputElement>();
    groups.set(e.form, group);
    const kept = group.get(e.name);
    if (kept === undefined || (!kept.checked && e.checked)) group.set(e.name, e);
  }
  const shown = new Set([...groups.values()].flatMap((g) => [...g.values()]));
  const kept = candidates.filter((e) => !(e instanceof HTMLInputElement && e.type === "radio" && e.name !== "") || shown.has(e));
  const positive = kept.filter((e) => e.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex);
  return [...positive, ...kept.filter((e) => e.tabIndex === 0)];
}

/** Moves focus to the next element in tab order (`step` 1) or the one before (-1), wrapping at the ends. */
function moveFocus(doc: Document, step: 1 | -1): void {
  const order = tabOrder(doc);
  if (order.length === 0) return;
  const at = order.indexOf(focusedElement(doc) as HTMLElement);
  const next = at === -1 ? (step === 1 ? 0 : order.length - 1) : (at + step + order.length) % order.length;
  order[next]!.focus();
}

/** The element that has focus, followed into shadow roots, open or closed; null if none has. */
export function focusedElement(doc: Document): Element | null {
  let focused = doc.activeElement;
  for (let root = focused && shadowRootOf(focused); focused !== null && root?.activeElement; root = shadowRootOf(focused)) focused = root.activeElement;
  return focused;
}

/**
 * Submits the element's form as Enter in one of its fields would: by clicking
 * its default button, the first submit button, so that the button's own
 * handlers run; without one, by submitting the form, unless it has more than
 * one field that blocks that. An element in no form submits nothing, and is fine.
 */
function submitImplicitly(element: Element): NotSubmitted | undefined {
  // A form control's own form, which its `form` attribute may name, or none; an editor's enclosing form.
  const form = "form" in element ? (element as HTMLInputElement).form : element.closest("form");
  if (!form) return undefined;
  const controls = [...form.elements];
  const button = controls.find(isSubmitButton);
  if (button !== undefined) {
    if (button.matches(":disabled")) return { failed: "not-submitted", why: "button-disabled" };
    button.click();
    return undefined;
  }
  const blocking = controls.filter((c) => c instanceof HTMLInputElement && BLOCKS_IMPLICIT_SUBMISSION.has(c.type));
  if (blocking.length > 1) return { failed: "not-submitted", why: "no-button" };
  form.requestSubmit();
  return undefined;
}

function isSubmitButton(element: Element): element is HTMLButtonElement | HTMLInputElement {
  if (element instanceof HTMLButtonElement) return element.type === "submit";
  return element instanceof HTMLInputElement && (element.type === "submit" || element.type === "image");
}
