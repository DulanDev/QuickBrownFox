/**
 * Synthetic actions on an element, as a user's mouse would make them. Firefox
 * gives extensions no trusted input (ADR 0001), so the page gets the same
 * events, in the same order, as for a real click, dispatched on the element.
 * Checks that the element can take the click (visible, enabled, not covered)
 * come later; this only aims and fires.
 */

/** Where an element was clicked, in its frame's viewport. */
interface Point {
  x: number;
  y: number;
}

/** The elements a click focuses: those a user's mousedown would. */
const FOCUSABLE = "a[href], area[href], button, input, select, textarea, iframe, summary, [tabindex], [contenteditable]:not([contenteditable='false'])";

/**
 * Scrolls the element into the middle of the view, then clicks its centre:
 * pointer and mouse over, enter and move, then down, focus, up and click.
 * A page that cancels `pointerdown` gets no `mousedown` or `mouseup`, and one
 * that cancels `mousedown` gets no focus change, as with a real mouse.
 */
export function click(element: Element): void {
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const point = centreOf(element);
  hover(element, point);
  const pointerDown = firePointer(element, "pointerdown", point, 1);
  let mouseDown = true;
  if (pointerDown) mouseDown = fireMouse(element, "mousedown", point, 1);
  if (mouseDown) focusFrom(element);
  firePointer(element, "pointerup", point, 0);
  if (pointerDown) fireMouse(element, "mouseup", point, 0);
  fireMouse(element, "click", point, 0);
}

/** The pointer moves onto the element. */
function hover(element: Element, point: Point): void {
  firePointer(element, "pointerover", point, 0);
  firePointer(element, "pointerenter", point, 0);
  fireMouse(element, "mouseover", point, 0);
  fireMouse(element, "mouseenter", point, 0);
  firePointer(element, "pointermove", point, 0);
  fireMouse(element, "mousemove", point, 0);
}

/** The centre of the element's first box, or of its bounding box if it has none. */
function centreOf(element: Element): Point {
  const box = element.getClientRects()[0] ?? element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

/** Focus moves to the element, or the nearest ancestor that takes focus, as a mousedown would move it. */
function focusFrom(element: Element): void {
  const target = element.closest(FOCUSABLE);
  if (target instanceof HTMLElement || target instanceof SVGElement) target.focus({ preventScroll: true });
}

/** `mouseenter` and `pointerenter` neither bubble nor cross shadow boundaries; every other event does. */
const isEnter = (type: string) => type.endsWith("enter");

function mouseInit(type: string, point: Point, buttons: number): MouseEventInit {
  const enter = isEnter(type);
  return {
    bubbles: !enter,
    cancelable: !enter,
    composed: !enter,
    view: window,
    clientX: point.x,
    clientY: point.y,
    screenX: window.screenX + point.x,
    screenY: window.screenY + point.y,
    button: 0,
    buttons,
    detail: type === "click" || type === "mousedown" || type === "mouseup" ? 1 : 0,
  };
}

/** Fires a mouse event; false if the page cancelled it. */
function fireMouse(element: Element, type: string, point: Point, buttons: number): boolean {
  return element.dispatchEvent(new MouseEvent(type, mouseInit(type, point, buttons)));
}

/** Fires a pointer event for the primary mouse pointer; false if the page cancelled it. */
function firePointer(element: Element, type: string, point: Point, buttons: number): boolean {
  const init: PointerEventInit = { ...mouseInit(type, point, buttons), pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1, pressure: buttons === 0 ? 0 : 0.5 };
  return element.dispatchEvent(new PointerEvent(type, init));
}
