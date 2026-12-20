/**
 * A form field's current value, as `get value` reads it. Runs in the page.
 * It agrees with the Snapshot: the fields that show a value or a checked
 * state there are the ones that have one here. A secret field's value (a
 * password, card number, security code or one-time code) is never read.
 */
import { innerTextOf, secretField } from "./secret.ts";

export type FieldValue =
  | { kind: "text"; text: string }
  | { kind: "checked"; checked: boolean }
  | { kind: "options"; selected: string[] };

/** Inputs that are pressed, not filled: they hold no value of the user's. */
const BUTTON_TYPES = new Set(["button", "submit", "reset", "image", "file", "hidden"]);

/** Roles whose state is checked or not, when an element plays them with ARIA. */
const CHECKED_ROLES = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);

/** The element's value, or why it has none to read. */
export function readValue(element: Element): FieldValue | "no-value" | { secret: string } {
  const secret = secretField(element);
  if (secret !== undefined) return { secret };
  if (element instanceof HTMLInputElement) {
    if (element.type === "checkbox" || element.type === "radio") return { kind: "checked", checked: element.checked };
    if (BUTTON_TYPES.has(element.type)) return "no-value";
    return { kind: "text", text: element.value };
  }
  if (element instanceof HTMLTextAreaElement) return { kind: "text", text: element.value };
  if (element instanceof HTMLSelectElement) {
    return { kind: "options", selected: [...element.selectedOptions].map((o) => o.label.trim()) };
  }
  if (element instanceof HTMLElement && element.isContentEditable) return { kind: "text", text: innerTextOf(element) };
  const role = element.getAttribute("role");
  if (role !== null && CHECKED_ROLES.has(role)) return { kind: "checked", checked: element.getAttribute("aria-checked") === "true" };
  return "no-value";
}
