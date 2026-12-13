/**
 * Synthetic keys. The page gets the events a key press makes, but since they
 * are untrusted the browser does none of the key's default actions: where a
 * user would expect one, such as Enter submitting a form, the engine does it.
 */

/** Why pressing Enter in a field submitted nothing, though the field is in a form. */
export type NotSubmitted = { failed: "not-submitted"; why: "no-button" | "button-disabled" };

/** Input types that block implicit submission when a form without a submit button has more than one of them. */
const BLOCKS_IMPLICIT_SUBMISSION = new Set([
  "text", "search", "url", "tel", "email", "password", "date", "month", "week", "time", "datetime-local", "number",
]);

/**
 * Presses Enter on the element: keydown, keypress and keyup. Unless the page
 * cancels the keydown or keypress, the form the element sits in is submitted,
 * as Enter in a field submits it (HTML's implicit submission). No new line is
 * typed: this is Enter to send, not to edit.
 */
export function pressEnterToSubmit(element: Element): NotSubmitted | undefined {
  const init: KeyboardEventInit = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true, view: window };
  let proceed = element.dispatchEvent(new KeyboardEvent("keydown", init));
  if (proceed) proceed = element.dispatchEvent(new KeyboardEvent("keypress", { ...init, charCode: 13 }));
  const failed = proceed ? submitImplicitly(element) : undefined;
  element.dispatchEvent(new KeyboardEvent("keyup", init));
  return failed;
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
