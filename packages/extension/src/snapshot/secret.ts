/**
 * Which form fields are secret (a password, card number, security code or
 * one-time code), and text without what they hold. Their values must never
 * reach an agent, so whatever reads a page's text or fields goes by this one
 * rule. Runs in the page.
 */

/** Autocomplete tokens that mark a field as secret, and what `get value` calls such a field. */
const SECRET_TOKENS = new Map([
  ["current-password", "a password field"],
  ["new-password", "a password field"],
  ["cc-number", "a card number field"],
  ["cc-csc", "a card security code field"],
  ["one-time-code", "a one-time code field"],
]);

/**
 * What a secret field is, such as "a card number field", or undefined if the
 * element is not one. A password field stays secret after a "show password"
 * toggle makes it `type=text`, through its autocomplete token.
 */
export function secretField(element: Element): string | undefined {
  // Asked of every element a name is made of, so most are ruled out by their tag: `instanceof` is slow in a content script.
  if (element.localName !== "input" && element.localName !== "textarea") return undefined;
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) return undefined;
  if (element instanceof HTMLInputElement && element.type === "password") return "a password field";
  const tokens = (element.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/);
  for (const token of tokens) {
    const what = SECRET_TOKENS.get(token);
    if (what !== undefined) return what;
  }
  return undefined;
}

/** A CSS selector for the secret fields, as `secretField` names them. It may match a few fields more. */
export const SECRET_FIELDS = [
  'input[type="password" i]',
  ...[...SECRET_TOKENS.keys()].map((token) => `:is(input, textarea)[autocomplete*="${token}" i]`),
].join(", ");

/**
 * The element's `innerText`, or for one that has none, such as an SVG image,
 * all the text in it, without secret fields' values. `innerText` leaves
 * fields out, but for an element that is `display: none` it gives all the
 * text in it too, and that holds the text of a `<textarea>`.
 */
export function innerTextOf(element: Element): string {
  const all = element.textContent ?? "";
  const text = element instanceof HTMLElement ? element.innerText : all;
  return text === all ? textWithoutSecrets(element) : text;
}

/** The element's `textContent`, without that of the secret fields in it. */
function textWithoutSecrets(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) return node.nodeValue ?? "";
  if (node.nodeType !== Node.ELEMENT_NODE || secretField(node as Element) !== undefined) return "";
  return [...node.childNodes].map(textWithoutSecrets).join("");
}
