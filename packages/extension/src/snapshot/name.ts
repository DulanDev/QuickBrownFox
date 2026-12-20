/**
 * Accessible names, without secret fields' values. A name can be made of the
 * fields inside an element, or of those it points to, so every name is
 * computed here: nothing else calls `computeAccessibleName`.
 *
 * `isSecret` is an option our patch adds to `dom-accessibility-api`
 * (`patches/`), as the library reads fields' values itself.
 */
import { computeAccessibleName } from "dom-accessibility-api";
import { secretField } from "./secret.ts";

/** The element's accessible name, on one line. `hidden` names an element that reads as hidden too. */
export function accessibleName(element: Element, { hidden = false } = {}): string {
  const name = computeAccessibleName(element, { hidden, isSecret: (e) => secretField(e) !== undefined });
  return name.replace(/\s+/g, " ").trim();
}
