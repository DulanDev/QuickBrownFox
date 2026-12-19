/**
 * A synthetic drag of one element onto another, as a user's mouse would make
 * it. The pointer goes down on the source and moves a little. If the source,
 * or an element around it, is draggable and the page lets the drag start, the
 * rest is HTML drag and drop: `dragstart`, `drag`, `dragenter` and `dragover`
 * on the target, `drop` if the page accepts it, then `dragend`, all with one
 * shared `DataTransfer`. Otherwise the pointer moves in steps to the target
 * and is released there, for lists that sort with pointer events alone.
 */
import { aim, composedParent, fireMouse, firePointer, hitAt, hover, mouseInit, type AimFailure, type Point } from "./actions.ts";

/**
 * Which end of a drag can't be acted on, and why. `late` if the target failed
 * once the drag had begun: the page has seen it start, so it must not be tried again.
 */
export type DragFailure = AimFailure & { end: "source" | "target"; late?: true };

/** How far the pointer moves on the source before the drag starts, as a browser needs it to. */
const START_PX = 6;

/** How many moves the pointer makes on its way from the source to the target. */
const STEPS = 8;

/**
 * Drags `source` onto `target`, once both pass the checks a click makes:
 * attached, visible, enabled and not covered. The target is checked again,
 * and scrolled into view, while the button is held, as a user's drag would
 * scroll it. Undefined once dropped.
 */
export function drag(source: Element, target: Element): DragFailure | undefined {
  // Check both before pressing, so that a drag that can't end never starts.
  const early = aim(target, { enabled: true });
  if ("failed" in early) return { ...early, end: "target" };
  const from = aim(source, { enabled: true });
  if ("failed" in from) return { ...from, end: "source" };

  const start = from.point;
  hover(from.element, start);
  // A page that cancels pointerdown gets no mouse events until the button is up.
  const mouse = firePointer(from.element, "pointerdown", start, 1);
  const mouseDown = mouse ? fireMouse(from.element, "mousedown", start, 1) : true;
  const moved = { x: start.x + START_PX, y: start.y };
  firePointer(from.element, "pointermove", moved, 1);
  if (mouse) fireMouse(from.element, "mousemove", moved, 1);

  const draggable = draggableAround(from.element);
  if (draggable !== undefined && mouseDown) {
    const data = new DataTransfer();
    if (fireDrag(draggable, "dragstart", moved, data)) {
      // The browser takes over the pointer: the page gets drag events only.
      firePointer(from.element, "pointercancel", moved, 0);
      return dropByDragEvents(draggable, target, moved, data);
    }
  }
  return dropByPointer(from.element, target, moved, mouse);
}

/** The rest of an HTML drag, once `dragstart` let it begin. */
function dropByDragEvents(draggable: Element, target: Element, from: Point, data: DataTransfer): DragFailure | undefined {
  fireDrag(draggable, "drag", from, data);
  const to = aim(target, { enabled: true });
  if ("failed" in to) {
    data.dropEffect = "none";
    fireDrag(draggable, "dragend", from, data);
    return { ...to, end: "target", late: true };
  }
  const over = hitAt(target.ownerDocument, to.point) ?? to.element;
  fireDrag(over, "dragenter", to.point, data);
  fireDrag(draggable, "drag", to.point, data);
  // The page accepts a drop by cancelling dragover.
  const accepted = !fireDrag(over, "dragover", to.point, data) && data.effectAllowed !== "none";
  if (accepted) {
    if (data.dropEffect === "none") data.dropEffect = defaultEffect(data.effectAllowed);
    fireDrag(over, "drop", to.point, data);
  } else {
    fireDrag(over, "dragleave", to.point, data);
    data.dropEffect = "none";
  }
  fireDrag(draggable, "dragend", to.point, data);
  return undefined;
}

/** The rest of a drag made with pointer events alone: moves in steps to the target, then the release. */
function dropByPointer(source: Element, target: Element, from: Point, mouse: boolean): DragFailure | undefined {
  const doc = source.ownerDocument;
  const to = aim(target, { enabled: true });
  if ("failed" in to) {
    // Let go where the drag started, so the page ends it.
    release(source, from, mouse);
    return { ...to, end: "target", late: true };
  }
  let last: Element = source;
  for (let step = 1; step <= STEPS; step++) {
    const point = { x: from.x + ((to.point.x - from.x) * step) / STEPS, y: from.y + ((to.point.y - from.y) * step) / STEPS };
    const at = hitAt(doc, point) ?? last;
    if (at !== last && mouse) {
      hover(at, point, 1);
    } else {
      if (at !== last) {
        firePointer(last, "pointerout", point, 1);
        firePointer(at, "pointerover", point, 1);
      }
      firePointer(at, "pointermove", point, 1);
      if (mouse) fireMouse(at, "mousemove", point, 1);
    }
    last = at;
  }
  release(last, to.point, mouse);
  return undefined;
}

/** The button comes up at the point. A drag clicks nothing. */
function release(element: Element, point: Point, mouse: boolean): void {
  firePointer(element, "pointerup", point, 0);
  if (mouse) fireMouse(element, "mouseup", point, 0);
}

/** The element itself or the nearest one around it, across shadow roots, that a user can drag. */
function draggableAround(element: Element): HTMLElement | undefined {
  for (let at: Element | null = element; at !== null; at = composedParent(at)) {
    if (at instanceof HTMLElement && at.draggable) return at;
  }
  return undefined;
}

/** The drop effect a browser picks when the page accepts a drop without choosing one. */
function defaultEffect(allowed: string): "copy" | "move" | "link" {
  // Never "none": a drop is refused before this when the source allows no effect.
  const lower = allowed.toLowerCase();
  if (lower === "uninitialized" || lower === "all" || lower.includes("move")) return "move";
  if (lower.includes("copy")) return "copy";
  return "link";
}

/** Events of a drag that the page may cancel: the rest can't be. */
const CANCELABLE = new Set(["dragstart", "drag", "dragenter", "dragover", "drop"]);

/** Fires a drag event with the drag's `DataTransfer`; false if the page cancelled it. Unlike `mouseenter`, `dragenter` and `dragleave` bubble. */
function fireDrag(element: Element, type: string, point: Point, data: DataTransfer): boolean {
  const buttons = type === "drop" || type === "dragend" ? 0 : 1;
  const init: DragEventInit = { ...mouseInit(type, point, buttons, 0), bubbles: true, composed: true, cancelable: CANCELABLE.has(type), dataTransfer: data };
  return element.dispatchEvent(new DragEvent(type, init));
}
