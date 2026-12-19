/**
 * Synthetic actions on an element, as a user's mouse would make them. Firefox
 * gives extensions no trusted input (ADR 0001), so the page gets the same
 * events, in the same order, as for a real click, dispatched on the element.
 *
 * Before it acts, an action checks that a user could do the same: the element
 * is attached, visible, enabled and not covered at the point the pointer goes
 * to (`aim`). Each action that takes an element, such as `fill`, calls
 * `aim` with the checks it needs, then acts on the element and point it gives.
 */
import type { ScrollDirection, ScrollResult, UploadFile } from "@quickbrownfox/protocol";
import { computeAccessibleName } from "dom-accessibility-api";
import { characterKey, parseKey } from "@quickbrownfox/protocol";
import { caretToEnd, editingHost, isFormatted, replaceEditorText, replaceFieldText, textField, type TextField } from "./editing.ts";
import { focusedElement, followFocus, holdsFrame, isFocusable, moveFocus, tellFocus } from "./focus.ts";
import { ENTER, pressKey, type NotSubmitted } from "./keyboard.ts";
import { renderedElements, shadowRootOf } from "./rendered.ts";

/** Where an element is aimed at, in its frame's viewport. */
export interface Point {
  x: number;
  y: number;
}

/** Why an element can't take an action now. `by` describes what covers it, such as `div "Cookie banner"`. */
export type AimFailure = { failed: "hidden" | "disabled" | "outside" } | { failed: "covered"; by: string };

/** What an action needs of its element, besides being attached and visible. */
export interface AimNeeds {
  /** The element must be enabled: not disabled, nor `aria-disabled`. Hovering doesn't need this. */
  enabled: boolean;
  /**
   * Nothing may cover the point aimed at. True unless said otherwise: only an
   * action that sets a control's state without the pointer, as `select` does, skips it.
   */
  uncovered?: boolean;
  /**
   * A checkbox or radio that is hidden or covered, as custom-styled ones are,
   * is aimed at through a label of its own that a user could click instead.
   */
  throughLabel?: boolean;
  /**
   * The element may be under a modal dialog, which makes the rest of the page
   * inert. False unless said otherwise, even when `uncovered` is false: only
   * scrolling an element into view, which acts on nothing, allows this.
   */
  allowUnderModal?: boolean;
}

/** The element to act on, maybe a label in place of the target, and the point to aim at. */
export interface Aim {
  element: Element;
  point: Point;
}

/**
 * Scrolls the element into the middle of the view and checks that a user
 * could act on it: it is attached, visible, enabled if `needs` says so, and
 * what is at its centre is the element itself, something inside it, or one of
 * its labels; and no modal dialog makes it inert. The element and point to act
 * on, or why it can't be acted on.
 */
export function aim(element: Element, needs: AimNeeds): Aim | AimFailure {
  const aimed = aimIgnoringModal(element, needs);
  if ("failed" in aimed || needs.allowUnderModal === true) return aimed;
  const modal = modalOver(element);
  return modal === undefined ? aimed : { failed: "covered", by: describeElement(modal) };
}

/** Every check `aim` makes but the modal dialog one. */
function aimIgnoringModal(element: Element, needs: AimNeeds): Aim | AimFailure {
  if (!element.isConnected) return { failed: "hidden" };
  if (needs.enabled && isDisabled(element)) return { failed: "disabled" };
  const uncovered = needs.uncovered !== false;
  const direct = aimAt(element, element, uncovered);
  if (!("failed" in direct) || !needs.throughLabel || !isToggle(element)) return direct;
  // A custom-styled checkbox hides its input and shows its label: a user clicks that.
  for (const label of (element as HTMLInputElement).labels ?? []) {
    const through = aimAt(label, element, uncovered);
    if (!("failed" in through)) return through;
  }
  return direct;
}

/** Aims at `element`, which may be a label standing in for the `control`; checks what covers it if `uncovered`. */
function aimAt(element: Element, control: Element, uncovered: boolean): Aim | AimFailure {
  if (!isVisible(element)) return { failed: "hidden" };
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const point = centreOf(element);
  // Shown, but clipped out of view, as in a box scrolled away from it.
  if (point === undefined) return { failed: "outside" };
  if (!uncovered) return { element, point };
  const hit = hitAt(element.ownerDocument, point);
  if (hit === null) return { failed: "hidden" };
  if (takesPointer(hit, element, control)) return { element, point };
  return { failed: "covered", by: describeElement(coverOf(hit, element)) };
}

/**
 * Clicks the element at the point: pointer and mouse over, enter and move,
 * then down, focus, up and click. A page that cancels `pointerdown` gets no
 * `mousedown` or `mouseup`, and one that cancels `mousedown` gets no focus
 * change, as with a real mouse.
 */
export function click(element: Element, point: Point): void {
  hover(element, point);
  press(element, point, 1);
}

/** Double-clicks the element at the point: two clicks, then `dblclick`, as a user's double click makes them. */
export function dblclick(element: Element, point: Point): void {
  hover(element, point);
  press(element, point, 1);
  press(element, point, 2);
  fireMouse(element, "dblclick", point, 0, 2);
}

/**
 * The pointer moves onto the element: out of and leaving the element it was
 * last on in this document, then over and entering the element and each
 * element around it that it was not already in, then moving. `buttons` are
 * the mouse buttons held down, as in a drag.
 */
export function hover(element: Element, point: Point, buttons = 0): void {
  const previous = lastHovered?.deref();
  lastHovered = new WeakRef(element);
  const before = previous?.isConnected && previous !== element ? composedAncestry(previous) : [];
  const after = composedAncestry(element);
  if (previous !== undefined && before.length > 0) {
    const left = before.filter((e) => !after.includes(e));
    firePointer(previous, "pointerout", point, buttons);
    for (const e of left) firePointer(e, "pointerleave", point, buttons);
    fireMouse(previous, "mouseout", point, buttons);
    for (const e of left) fireMouse(e, "mouseleave", point, buttons);
  }
  // Enter events go from the outermost element entered to the innermost.
  const entered = (previous === element ? [] : after.filter((e) => !before.includes(e))).reverse();
  firePointer(element, "pointerover", point, buttons);
  for (const e of entered) firePointer(e, "pointerenter", point, buttons);
  fireMouse(element, "mouseover", point, buttons);
  for (const e of entered) fireMouse(e, "mouseenter", point, buttons);
  firePointer(element, "pointermove", point, buttons);
  fireMouse(element, "mousemove", point, buttons);
}

/** The element the pointer was last moved onto in this document, so the next move can leave it. */
let lastHovered: WeakRef<Element> | undefined;

/** An action to do on an element, as the page engine's `act` takes it, without the target. */
export type ActionSpec =
  | { action: "click" | "dblclick" | "hover" }
  /** Choose these options, by value or label, and no others. */
  | { action: "select"; options: string[] }
  /** Bring a checkbox, radio or switch to this state. */
  | { action: "check"; checked: boolean }
  /** Replace a field's text with this, then maybe submit its form as Enter would. The text is never echoed. */
  | { action: "fill"; text: string; submit?: boolean }
  /** Type this at the end of a field's text, key by key. Never echoed. */
  | { action: "type"; text: string }
  /** Press this key, such as `Shift+Tab`, on the element. */
  | { action: "press"; key: string }
  /** Set a file input's files to these, as choosing them in the file picker does. */
  | { action: "upload"; files: UploadFile[] };

/** Why an action can't be done on its element, as `perform` says. */
export type ActionFailure =
  | AimFailure
  | { failed: "not-select" | "not-checkable" | "single-select" | "radio-uncheck" }
  /** Options the select lacks; `options` lists the first of those it has, `count` how many it has in all. */
  | { failed: "no-option"; missing: string[]; options: string[]; count: number }
  /** The control was clicked but stayed `checked`: the page undid or ignored the click. */
  | { failed: "unchanged"; checked: boolean }
  /** Not a place to type: no text input, textarea or contenteditable editor. */
  | { failed: "not-editable" | "read-only" }
  /** An input of this type, such as number or date, would not take the text, or can't be typed into key by key. */
  | { failed: "rejected" | "type-formatted"; type: string }
  /** The key name is not one `parseKey` knows; or, pressing on the focused element, focus is inside a frame. */
  | { failed: "bad-key" | "focus-in-frame" }
  /** Not a file input, nor a label for one; or several files for an input without `multiple`. */
  | { failed: "not-file-input" | "single-file" }
  /** Enter in the field submits nothing; `filled` if `fill` put its text in first. */
  | (NotSubmitted & { filled?: true });

/** How many of a select's options a missing-option failure lists. */
const MAX_OPTIONS_LISTED = 30;

/** What each pointer action does once its element is aimed at. */
const POINTER = { click, dblclick, hover } as const;

/**
 * Does the action on the element, once it passes the checks the action needs:
 * every action needs it visible and, but for `select`, uncovered; all but
 * `hover` need it enabled. A click, check or uncheck goes through a custom
 * checkbox's label when its input is hidden. Undefined once done.
 */
export async function perform(element: Element, spec: ActionSpec): Promise<ActionFailure | undefined> {
  const failed = await act(element, spec);
  followFocus(element.ownerDocument);
  return failed;
}

function act(element: Element, spec: ActionSpec): ActionFailure | undefined | Promise<ActionFailure | undefined> {
  switch (spec.action) {
    case "click":
    case "dblclick":
    case "hover": {
      const aimed = aim(element, { enabled: spec.action !== "hover", throughLabel: spec.action === "click" });
      if ("failed" in aimed) return aimed;
      POINTER[spec.action](aimed.element, aimed.point);
      return undefined;
    }
    case "select":
      return select(element, spec.options);
    case "check":
      return check(element, spec.checked);
    case "fill":
      return fill(element, spec.text, spec.submit === true);
    case "type":
      return type(element, spec.text);
    case "press":
      return pressOn(element, spec.key);
    case "upload":
      return upload(element, spec.files);
  }
}

/**
 * Sets a file input's files, as choosing them in the file picker does, then
 * fires `input` and `change`. The target may be the input or a label for it.
 * The input may be hidden, as a styled upload button's often is, but it must
 * be enabled and not under a modal dialog.
 */
function upload(element: Element, files: UploadFile[]): ActionFailure | undefined {
  const control = element instanceof HTMLLabelElement ? element.control : element;
  if (!(control instanceof HTMLInputElement) || control.type !== "file") return { failed: "not-file-input" };
  if (files.length > 1 && !control.multiple) return { failed: "single-file" };
  if (!control.isConnected) return { failed: "hidden" };
  if (isDisabled(control)) return { failed: "disabled" };
  const modal = modalOver(control);
  if (modal !== undefined) return { failed: "covered", by: describeElement(modal) };
  const transfer = new DataTransfer();
  for (const file of files) {
    const bytes = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
    transfer.items.add(new File([bytes], file.name, { type: file.type }));
  }
  control.files = transfer.files;
  control.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
  return undefined;
}

/**
 * Replaces the field's text with `text`, as a user who selects all of it and
 * types would, so that a framework sees it (see `replaceFieldText` and
 * `replaceEditorText`). Then, with `submit`, Enter is pressed in it to submit its form.
 */
function fill(element: Element, text: string, submit: boolean): ActionFailure | undefined {
  const found = editableOf(element);
  if ("failed" in found) return found;
  const { field, host } = found;
  const target = field ?? host!;
  const aimed = aim(target, { enabled: true, uncovered: false });
  if ("failed" in aimed) return aimed;
  if (field?.readOnly) return { failed: "read-only" };
  focusField(target);
  if (field !== undefined) {
    const failed = replaceFieldText(field, text);
    if (failed !== undefined) return failed;
  } else {
    replaceEditorText(host!, text);
  }
  if (!submit) return undefined;
  const failed = pressKey(target, ENTER, { enterSubmits: true });
  return failed === undefined ? undefined : { ...failed, filled: true };
}

/**
 * Types the text at the end of what the field holds, key by key, then fires
 * `change` once, as leaving the field would. A number or date field takes
 * its value whole, so `type` refuses it.
 */
function type(element: Element, text: string): ActionFailure | undefined {
  const found = editableOf(element);
  if ("failed" in found) return found;
  const { field, host } = found;
  const target = field ?? host!;
  if (field !== undefined && isFormatted(field)) return { failed: "type-formatted", type: field.type };
  const aimed = aim(target, { enabled: true, uncovered: false });
  if ("failed" in aimed) return aimed;
  if (field?.readOnly) return { failed: "read-only" };
  // Typing goes on from the end, not from wherever focusing put the caret.
  const anchor = target.ownerDocument.getSelection()?.anchorNode ?? null;
  if (focusField(target) || (field === undefined && (anchor === null || !target.contains(anchor)))) caretToEnd(target);
  const before = field?.value;
  for (const char of text) pressKey(target, { ...characterKey(char), ctrl: false, shift: false, alt: false, meta: false }, { enterSubmits: false });
  // As leaving the field would, once, if the text changed.
  if (field !== undefined && field.value !== before) field.dispatchEvent(new Event("change", { bubbles: true }));
  return undefined;
}

/**
 * Presses the key on the element, focusing it first: its editing host, if
 * it is inside an editor. The element must be visible and enabled.
 */
function pressOn(element: Element, key: string): ActionFailure | undefined {
  const press = parseKey(key);
  if (press === undefined) return { failed: "bad-key" };
  const target = editingHost(element) ?? element;
  const aimed = aim(target, { enabled: true, uncovered: false });
  if ("failed" in aimed) return aimed;
  focusField(target);
  return pressKey(target, press, { enterSubmits: false });
}

/**
 * Presses the key on the element that has focus, inside shadow roots too, or
 * on the page if none has. Focus inside a frame can't be followed from here.
 */
export function pressFocused(doc: Document, key: string): ActionFailure | undefined {
  const press = parseKey(key);
  if (press === undefined) return { failed: "bad-key" };
  // It may have had focus since the page loaded.
  tellFocus(doc);
  const focused = focusedElement(doc);
  if (holdsFrame(focused)) return { failed: "focus-in-frame" };
  const element = focused ?? doc.body ?? doc.documentElement;
  const failed = pressKey(editingHost(element) ?? element, press, { enterSubmits: false });
  followFocus(doc);
  return failed;
}

/** The field or editor the element is, or why it is none. */
function editableOf(element: Element): { field?: TextField; host?: HTMLElement } | ActionFailure {
  const field = textField(element);
  if (field !== undefined) return { field };
  const host = editingHost(element);
  return host === undefined ? { failed: "not-editable" } : { host };
}

/** Focuses the element, and lets the page know if it doesn't yet. True if the element didn't have focus. */
function focusField(element: Element): boolean {
  if (!isFocusable(element)) return false;
  const had = element.ownerDocument.activeElement === element;
  moveFocus(element, { preventScroll: true });
  return !had;
}

/**
 * Chooses the options in a `<select>`, each named by its value or, failing
 * that, its label, and no others, then fires `input` and `change` as a
 * user's choice does. A single select takes one option.
 */
function select(element: Element, wanted: string[]): ActionFailure | undefined {
  if (!(element instanceof HTMLSelectElement)) return { failed: "not-select" };
  if (wanted.length > 1 && !element.multiple) return { failed: "single-select" };
  const options = [...element.options];
  // A disabled option can't be chosen: it counts as missing, as a user can't pick it either.
  const enabled = options.filter((o) => !o.disabled);
  const label = (o: HTMLOptionElement) => o.label.replace(/\s+/g, " ").trim();
  const chosen = new Set<HTMLOptionElement>();
  const missing: string[] = [];
  for (const want of wanted) {
    const option = enabled.find((o) => o.value === want) ?? enabled.find((o) => label(o) === want.replace(/\s+/g, " ").trim());
    if (option === undefined) missing.push(want);
    else chosen.add(option);
  }
  if (missing.length > 0) {
    return { failed: "no-option", missing, options: enabled.slice(0, MAX_OPTIONS_LISTED).map(label), count: enabled.length };
  }
  const aimed = aim(element, { enabled: true, uncovered: false });
  if ("failed" in aimed) return aimed;
  moveFocus(element, { preventScroll: true });
  // As with a user's choice, choosing what is already chosen fires nothing.
  if (options.every((o) => o.selected === chosen.has(o))) return undefined;
  for (const option of options) option.selected = chosen.has(option);
  element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return undefined;
}

/** ARIA roles whose element `check` and `uncheck` set by clicking it. */
const CHECKABLE_ROLES = new Set(["checkbox", "switch", "radio", "menuitemcheckbox", "menuitemradio"]);

/** Whether the element is checked, or undefined if it is no checkbox, radio or switch. */
export function checkedState(element: Element): boolean | undefined {
  if (isToggle(element)) return element.checked;
  const role = element.getAttribute("role");
  if (role === null || !CHECKABLE_ROLES.has(role)) return undefined;
  return element.getAttribute("aria-checked") === "true";
}

/**
 * Brings a checkbox, radio or switch to the `checked` state by clicking it,
 * as a user would, or through its label when its input is hidden. Does
 * nothing if it is already there. A radio can't be unchecked by a click.
 */
async function check(element: Element, checked: boolean): Promise<ActionFailure | undefined> {
  const state = checkedState(element);
  if (state === undefined) return { failed: "not-checkable" };
  if (state === checked) return undefined;
  const radio = (isToggle(element) && element.type === "radio") || /^(menuitem)?radio$/.test(element.getAttribute("role") ?? "");
  if (radio && !checked) return { failed: "radio-uncheck" };
  const aimed = aim(element, { enabled: true, throughLabel: true });
  if ("failed" in aimed) return aimed;
  click(aimed.element, aimed.point);
  // A widget may set its state a moment later, after a microtask or on its next render.
  const deadline = Date.now() + SETTLE_MS;
  for (let tries = 0; checkedState(element) !== checked && Date.now() < deadline; tries++) {
    await (tries < 2 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, 20)));
  }
  const after = checkedState(element);
  return after === checked ? undefined : { failed: "unchanged", checked: after === true };
}

/** How long `check` gives a widget to show its new state after the click. */
const SETTLE_MS = 500;

/** How a scroll with no distance moves: most of a page, so the agent keeps a few lines it saw in view. */
const PAGE_FRACTION = 0.9;

/** Why an element can't be scrolled: hidden, out of reach, or nothing in it or around it scrolls. */
export type ScrollFailure = AimFailure | { failed: "not-scrollable" };

/**
 * Scrolls the page up or down by `pixels`, or by most of the view's height,
 * at once, as a mouse wheel would. A page that doesn't scroll itself, as an
 * app with a scrolling main panel, scrolls the box at the middle of the view.
 */
export function scrollPage(doc: Document, direction: ScrollDirection, pixels?: number): ScrollResult {
  const page = doc.scrollingElement ?? doc.documentElement;
  const view = doc.defaultView;
  const centre = view === null ? null : hitAt(doc, { x: view.innerWidth / 2, y: view.innerHeight / 2 });
  const inner = page.scrollHeight > page.clientHeight || centre === null ? undefined : scrollBoxOf(centre);
  return scrollBy(inner ?? page, direction, pixels, view?.innerHeight);
}

/**
 * Scrolls inside the element up or down by `pixels`, or by most of its
 * height: inside the element itself if it scrolls, else the nearest box
 * around it that does, short of the page.
 */
export function scrollWithin(element: Element, direction: ScrollDirection, pixels?: number): ScrollResult | ScrollFailure {
  if (!element.isConnected || !isVisible(element)) return { failed: "hidden" };
  const box = scrollBoxOf(element);
  if (box === undefined) return { failed: "not-scrollable" };
  return scrollBy(box, direction, pixels);
}

/**
 * Scrolls the element into the middle of the view, as `aim` does before an
 * action, once it is attached and visible. It need not be enabled or uncovered.
 */
export function scrollIntoView(element: Element): ScrollResult | ScrollFailure {
  const aimed = aim(element, { enabled: false, uncovered: false, allowUnderModal: true });
  return "failed" in aimed ? aimed : { kind: "into-view" };
}

/** Moves `box` up or down, at once even on a page that scrolls smoothly, and says where that left it. */
function scrollBy(box: Element, direction: ScrollDirection, pixels: number | undefined, viewHeight?: number): ScrollResult {
  const page = box === box.ownerDocument.scrollingElement;
  const height = page && viewHeight !== undefined ? viewHeight : box.clientHeight;
  const distance = pixels ?? Math.max(1, Math.round(height * PAGE_FRACTION));
  const before = box.scrollTop;
  box.scrollBy({ top: direction === "down" ? distance : -distance, behavior: "instant" });
  const top = Math.round(box.scrollTop);
  return { kind: "moved", moved: Math.round(Math.abs(box.scrollTop - before)), top, max: Math.max(0, Math.round(box.scrollHeight - box.clientHeight)) };
}

/** Overflow values that let a user scroll a box. */
const SCROLLS = new Set(["auto", "scroll", "overlay"]);

/**
 * The element, or the nearest box around it, across shadow roots, that a user
 * could scroll up or down: its content is taller than it, and its overflow
 * lets it scroll. Never the page itself; but a body that scrolls on its own,
 * under a root that doesn't, as some app shells do, counts.
 */
function scrollBoxOf(element: Element): Element | undefined {
  const doc = element.ownerDocument;
  for (let at: Element | null = element; at !== null; at = composedParent(at)) {
    if (at === doc.scrollingElement || at === doc.documentElement) return undefined;
    if (at.scrollHeight > at.clientHeight && SCROLLS.has(getComputedStyle(at).overflowY)) return at;
  }
  return undefined;
}

/** One press and release of the main button: the `detail`th click of a run. */
function press(element: Element, point: Point, detail: number): void {
  const pointerDown = firePointer(element, "pointerdown", point, 1);
  let mouseDown = true;
  if (pointerDown) mouseDown = fireMouse(element, "mousedown", point, 1, detail);
  if (mouseDown && detail === 1) focusFrom(element);
  firePointer(element, "pointerup", point, 0);
  if (pointerDown) fireMouse(element, "mouseup", point, 0, detail);
  fireMouse(element, "click", point, 0, detail);
}

/** The elements a click focuses: those a user's mousedown would. */
const FOCUSABLE = "a[href], area[href], button, input, select, textarea, iframe, summary, [tabindex], [contenteditable]:not([contenteditable='false'])";

/** Form controls that can be disabled with the `disabled` attribute, or by a disabled fieldset around them. */
const DISABLEABLE = "button, input, select, textarea, optgroup, option, fieldset";

/** Disabled as a user sees it: a disabled form control, or an element that is, or sits in one that is, `aria-disabled`. */
export function isDisabled(element: Element): boolean {
  if (element.matches(DISABLEABLE) && element.matches(":disabled")) return true;
  for (let at: Element | null = element; at !== null; at = composedParent(at)) {
    if (at.getAttribute("aria-disabled") === "true") return true;
  }
  return false;
}

/** A native checkbox or radio: the controls a label can stand in for. */
function isToggle(element: Element): element is HTMLInputElement {
  return element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio");
}

/**
 * Visible as a user sees it: it, or failing that something it shows, has a box
 * of some size that nothing around it hides. A link whose box is empty but
 * whose icon floats out of it, or an element with `display: contents`, is
 * visible through what it shows.
 */
export function isVisible(element: Element): boolean {
  return boxOf(element) !== undefined;
}

/** The most elements inside an element whose boxes are tried when its own is empty. */
const MAX_INNER_BOXES = 200;

/** The first box of some size that the element, or failing that an element it shows, draws visibly. */
function boxOf(element: Element): DOMRect | undefined {
  const own = shownBox(element);
  if (own !== undefined) return own;
  const inner = renderedElements(element).slice(0, MAX_INNER_BOXES);
  for (const e of inner) {
    if (e === element) continue;
    const box = shownBox(e);
    if (box !== undefined) return box;
  }
  return undefined;
}

/** The element's own first box of some size, if it is drawn visibly. */
function shownBox(element: Element): DOMRect | undefined {
  const box = [...element.getClientRects()].find((r) => r.width > 0 && r.height > 0);
  if (box === undefined) return undefined;
  return element.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: false } as CheckVisibilityOptions) ? box : undefined;
}

/**
 * The centre of the element's first visible box of some size, cut to the viewport,
 * as the point a user would aim at. Undefined if no part of it is in the
 * viewport, even after scrolling, as for an element in a box scrolled out of view.
 */
function centreOf(element: Element): Point | undefined {
  const box = boxOf(element);
  if (box === undefined) return undefined;
  const view = element.ownerDocument.defaultView;
  const width = view?.innerWidth ?? box.right;
  const height = view?.innerHeight ?? box.bottom;
  const left = Math.max(box.left, 0);
  const top = Math.max(box.top, 0);
  const right = Math.min(box.right, width);
  const bottom = Math.min(box.bottom, height);
  if (right <= left || bottom <= top) return undefined;
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
}

/** The innermost element at the point, inside shadow roots too, open or closed. */
export function hitAt(doc: Document, point: Point): Element | null {
  let hit = doc.elementFromPoint(point.x, point.y);
  for (let root = hit && shadowRootOf(hit); hit !== null && root !== null; root = shadowRootOf(hit)) {
    const inner = root.elementFromPoint(point.x, point.y);
    if (inner === null || inner === hit) break;
    hit = inner;
  }
  return hit;
}

/**
 * Whether what the pointer hits lets the action reach the element: the hit is
 * the element or inside it, or, for a control, inside one of its labels, which
 * passes a click on to it.
 */
function takesPointer(hit: Element, element: Element, control: Element): boolean {
  if (composedContains(element, hit) || composedContains(control, hit)) return true;
  const labels = (control as Partial<HTMLInputElement>).labels ?? [];
  return [...labels].some((label) => composedContains(label, hit));
}

/**
 * The modal dialog (opened with `showModal()`) that makes the element inert,
 * if one is open in its document and the element is not inside it. A user can
 * neither click nor type into the rest of the page until it closes. Not
 * caught yet: a modal in a shadow root or in a parent frame, and an element
 * inside a lower one of several stacked modals.
 */
function modalOver(element: Element): Element | undefined {
  const modals = [...element.ownerDocument.querySelectorAll("dialog:modal")];
  if (modals.length === 0 || modals.some((modal) => composedContains(modal, element))) return undefined;
  return modals.at(-1);
}

/** What covers the element: the outermost element around the hit that doesn't hold the element too, such as a whole banner. */
function coverOf(hit: Element, element: Element): Element {
  let cover = hit;
  for (let parent = composedParent(cover); parent !== null && !composedContains(parent, element); parent = composedParent(cover)) {
    cover = parent;
  }
  return cover;
}

/** The longest text that describes a covering element. */
const DESCRIBE_TEXT_CHARS = 40;

/** Where a user types text: the text an element holds there must never be echoed. */
const EDITABLE = "[contenteditable]:not([contenteditable='false']), textarea";

/**
 * An element as a person would point it out: its tag, then its accessible
 * name or the start of its text, such as `div "Cookie banner"`; else its id.
 * The text of an element that is, or holds, a place to type is never used.
 */
export function describeElement(element: Element): string {
  const tag = element.localName;
  const editable = (element as HTMLElement).isContentEditable || element.matches(EDITABLE) || element.querySelector(EDITABLE) !== null;
  const text = editable ? "" : element.textContent;
  const name = (element.getAttribute("aria-label") || computeAccessibleName(element) || text || "").replace(/\s+/g, " ").trim();
  if (name !== "") return `${tag} ${JSON.stringify(name.length > DESCRIBE_TEXT_CHARS ? `${name.slice(0, DESCRIBE_TEXT_CHARS - 1)}…` : name)}`;
  return element.id === "" ? tag : `${tag}#${element.id}`;
}

/** The element's parent, or a shadow root child's host. */
export function composedParent(element: Element): Element | null {
  const parent = element.parentNode;
  if (parent !== null && parent.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return (parent as ShadowRoot).host ?? null;
  return element.parentElement;
}

/** Whether `inner` is `outer` or sits inside it, across shadow roots. */
function composedContains(outer: Element, inner: Element): boolean {
  for (let at: Element | null = inner; at !== null; at = composedParent(at)) {
    if (at === outer) return true;
  }
  return false;
}

/** The element and every element around it, innermost first, across shadow roots. */
function composedAncestry(element: Element): Element[] {
  const all: Element[] = [];
  for (let at: Element | null = element; at !== null; at = composedParent(at)) all.push(at);
  return all;
}

/** Focus moves to the element, or the nearest ancestor that takes focus, as a mousedown would move it. */
function focusFrom(element: Element): void {
  const target = element.closest(FOCUSABLE);
  if (isFocusable(target)) moveFocus(target, { preventScroll: true });
}

/** `mouseenter`, `mouseleave` and their pointer kin neither bubble nor cross shadow boundaries; every other event does. */
const isEnterOrLeave = (type: string) => type.endsWith("enter") || type.endsWith("leave");

/** Events whose `detail` counts the clicks in a run. */
const COUNTED = new Set(["mousedown", "mouseup", "click", "dblclick"]);

export function mouseInit(type: string, point: Point, buttons: number, detail: number): MouseEventInit {
  const quiet = isEnterOrLeave(type);
  return {
    bubbles: !quiet,
    cancelable: !quiet,
    composed: !quiet,
    view: window,
    clientX: point.x,
    clientY: point.y,
    screenX: window.screenX + point.x,
    screenY: window.screenY + point.y,
    button: 0,
    buttons,
    detail: COUNTED.has(type) ? detail : 0,
  };
}

/** Fires a mouse event; false if the page cancelled it. */
export function fireMouse(element: Element, type: string, point: Point, buttons: number, detail = 1): boolean {
  return element.dispatchEvent(new MouseEvent(type, mouseInit(type, point, buttons, detail)));
}

/** Fires a pointer event for the primary mouse pointer; false if the page cancelled it. */
export function firePointer(element: Element, type: string, point: Point, buttons: number): boolean {
  const init: PointerEventInit = {
    ...mouseInit(type, point, buttons, 0),
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    width: 1,
    height: 1,
    pressure: buttons === 0 ? 0 : 0.5,
  };
  return element.dispatchEvent(new PointerEvent(type, init));
}
