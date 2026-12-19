/**
 * The page walk: builds the Snapshot outline of a document's accessible
 * elements, using `dom-accessibility-api` for roles and accessible names.
 * Runs in the page, in a content script.
 *
 * Hidden content (`display: none`, `visibility: hidden`, `aria-hidden`) is
 * left out. Elements without a meaningful role give way to their children.
 * An iframe is a node of its own with no children: its frame has its own
 * engine, whose Snapshot goes under it. Shadow roots, open and closed, are
 * walked where the page renders them, and slotted content in its slot (see
 * `rendered.ts`).
 */
import { computeAccessibleName, getRole, isDisabled } from "dom-accessibility-api";
import type { OutlineChild, OutlineNode } from "./outline.ts";
import { flowsInline, renderedChildren, renderedElements, renderedParent } from "./rendered.ts";
import { secretField } from "./value.ts";

/** Roles of elements an agent can act on: each gets a Ref. */
const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);

/** Roles that add nothing to the outline: their children take their place. */
const TRANSPARENT_ROLES = new Set(["generic", "none", "presentation", "document"]);

/** Roles that hold a value, shown after the line rather than as children. */
const VALUE_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider"]);

/** Elements whose contents are never page content. */
const SKIPPED = new Set(["script", "style", "noscript", "template", "head", "object", "embed"]);

/** Outline the document's body. */
export function walkDocument(doc: Document): OutlineChild[] {
  const root = doc.body ?? doc.documentElement;
  return root ? walkChildren(root, true) : [];
}

/**
 * Outline one element and what it holds, for a scoped Snapshot: its own node
 * comes first, even when it adds nothing to a full Snapshot (it shows as
 * `generic` then). Undefined if the walk would not show it: it is hidden.
 */
export function walkScope(element: Element): OutlineNode | undefined {
  if (!isShown(element)) return undefined;
  const framed = element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement;
  if (framed || roleOf(element) !== undefined) {
    const [own] = walkElement(element, true);
    return typeof own === "object" ? own : undefined;
  }
  return { ...nodeOf(element), interactive: false, children: walkChildren(element, true) };
}

/**
 * The outline of an element's children. `withText` is false where text is
 * hidden, or where it only repeats a name already given (a label's text).
 */
function walkChildren(parent: Element, withText: boolean): OutlineChild[] {
  const children: OutlineChild[] = [];
  for (const child of renderedChildren(parent)) {
    if (child.nodeType === Node.TEXT_NODE) {
      if (withText) addText(children, child.textContent ?? "");
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      for (const item of walkElement(child as Element, withText)) {
        if (typeof item === "string") addText(children, item);
        else children.push(item);
      }
    }
  }
  return children;
}

/** Add text, joining it to the text before it, with runs of white space made one space. */
function addText(children: OutlineChild[], text: string): void {
  const squeezed = text.replace(/\s+/g, " ");
  if (squeezed === "" || (squeezed === " " && children.length === 0)) return;
  const last = children.length - 1;
  if (typeof children[last] === "string") children[last] = (children[last] + squeezed).replace(/ {2,}/g, " ");
  else if (squeezed.trim() !== "") children.push(squeezed);
}

/** The outline of one element: a node, or its children when it adds nothing itself. */
function walkElement(element: Element, withText: boolean): OutlineChild[] {
  if (SKIPPED.has(element.localName)) return [];
  if (element.getAttribute("aria-hidden") === "true") return [];
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!style || style.display === "none") return [];
  if (element instanceof HTMLInputElement && element.type === "hidden") return [];
  // A `visibility: hidden` element is not shown, but a child of it may be.
  const visible = style.visibility !== "hidden" && style.visibility !== "collapse";

  if (element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement) {
    if (!visible) return [];
    const name = nameOf(element, "iframe");
    return [{ role: "iframe", name, props: [], interactive: false, frame: true, element, children: [] }];
  }

  const role = roleOf(element);
  if (!visible || role === undefined) {
    // A label's text is the name of its field, and a legend's the name of its fieldset: shown there.
    const namesSomething = (element instanceof HTMLLabelElement && element.control !== null) || element.localName === "legend";
    const children = walkChildren(element, visible && withText && !namesSomething);
    // A block element's text does not run into the text around it. A slot, `display: contents`, has no box of its own.
    if (visible && !flowsInline(style.display) && children.length > 0) return [" ", ...children, " "];
    return children;
  }
  return [nodeFor(element, role)];
}

/** The element's role, or undefined if it adds nothing to the outline. */
function roleOf(element: Element): string | undefined {
  if (element instanceof HTMLElement && element.isContentEditable) {
    // Only the editor's root counts; what is inside is its value.
    return element.parentElement?.isContentEditable ? undefined : "textbox";
  }
  // A legend names its fieldset, so it is text of no role of its own.
  if (element.localName === "legend") return undefined;
  let role = getRole(element) ?? fallbackRole(element);
  // A form or a section is a landmark only when it has a name.
  if ((role === "form" || role === "region") && computeAccessibleName(element) === "") role = null;
  if (role === null || TRANSPARENT_ROLES.has(role)) {
    // Something the page made focusable or draggable is something an agent can act on.
    const focusable = element.hasAttribute("tabindex") && (element as HTMLElement).tabIndex >= 0;
    return focusable || isMadeDraggable(element) ? "generic" : undefined;
  }
  return role;
}

/** The page made the element draggable itself, as a board's card is; links and images, draggable by default, don't count. */
function isMadeDraggable(element: Element): boolean {
  return element.getAttribute("draggable") === "true";
}

/** Roles `dom-accessibility-api` leaves out but an agent needs. */
function fallbackRole(element: Element): string | null {
  if (element.localName === "p") return "paragraph";
  if (element instanceof HTMLInputElement) {
    // password, date, time, … are typed into; file and color open a picker.
    return element.type === "file" || element.type === "color" ? "button" : "textbox";
  }
  return null;
}

/** The node for an element with a role: its name, states, value and children. */
function nodeFor(element: Element, role: string): OutlineNode {
  // A role of no interaction, such as a listitem, still gets a Ref when the page made it draggable. Being
  // focusable is not enough here: pages make whole regions focusable only so that keys scroll them.
  const interactive = INTERACTIVE_ROLES.has(role) || role === "generic" || isMadeDraggable(element);
  const node: OutlineNode = {
    role,
    name: nameOf(element, role),
    props: propsOf(element, role),
    interactive,
    element,
    children: [],
  };
  const value = VALUE_ROLES.has(role) ? valueOf(element) : undefined;
  if (value !== undefined) node.value = value;

  // A field's contents are its value. A select's options are listed, so an agent can see the choices.
  if (value !== undefined && !(element instanceof HTMLSelectElement)) return node;
  if (role === "checkbox" || role === "radio" || role === "switch") return node;
  const children = walkChildren(element, true);
  // Text that only repeats the name says nothing new.
  const text = children.every((c) => typeof c === "string") ? children.join("").trim() : undefined;
  node.children = text !== undefined && (text === "" || text === node.name) ? [] : children;
  return node;
}

/**
 * The element's accessible name, on one line. Where `dom-accessibility-api`
 * finds none, two sources browsers use are tried, as real pages lean on them:
 * a field's placeholder (HTML-AAM), and for a control named by its content,
 * the tooltip of an element inside it (Hacker News's upvote links hold only
 * `<div title="upvote">`).
 */
function nameOf(element: Element, role: string): string {
  // Firefox gives an image map's area no box of its own, which would read as hidden, so as nameless.
  const name = computeAccessibleName(element, { hidden: element instanceof HTMLAreaElement }).replace(/\s+/g, " ").trim();
  if (name !== "") return name;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    return (element.getAttribute("placeholder") ?? "").replace(/\s+/g, " ").trim();
  }
  if (!NAMED_BY_CONTENT.has(role)) return "";
  // A control inside it is named for itself, not for the control around it.
  const control = (e: Element) => e !== element && INTERACTIVE_ROLES.has(roleOf(e) ?? "");
  for (const inner of renderedElements(element, (e) => !hidesContents(e) && !control(e)).slice(1)) {
    const title = inner.getAttribute("title")?.replace(/\s+/g, " ").trim();
    if (title && !hidesContents(inner) && !isInvisible(inner) && !control(inner)) return title;
  }
  return "";
}

/** Interactive roles whose name comes from what they hold. */
const NAMED_BY_CONTENT = new Set(["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "tab", "treeitem"]);

/** The states and properties shown in brackets after the name. */
function propsOf(element: Element, role: string): string[] {
  const props: string[] = [];
  const aria = (name: string) => element.getAttribute(`aria-${name}`);
  if (role === "checkbox" || role === "radio" || role === "switch" || role === "menuitemcheckbox" || role === "menuitemradio") {
    const checked =
      element instanceof HTMLInputElement
        ? element.indeterminate
          ? "mixed"
          : String(element.checked)
        : (aria("checked") ?? "false");
    if (checked === "true") props.push("checked");
    else if (checked === "mixed") props.push("checked=mixed");
  }
  if (role === "heading") {
    const level = Number(aria("level")) || Number(/^h([1-6])$/.exec(element.localName)?.[1]) || 2;
    props.push(`level=${level}`);
  }
  if (role === "option" || role === "tab" || role === "treeitem") {
    const selected = element instanceof HTMLOptionElement ? element.selected : aria("selected") === "true";
    if (selected) props.push("selected");
  }
  if (aria("expanded") === "true") props.push("expanded");
  if (aria("pressed") === "true") props.push("pressed");
  if (isDisabled(element)) props.push("disabled");
  return props;
}

/** A field's value. A secret field's value (a password, card number, …) is never read. */
function valueOf(element: Element): string | undefined {
  if (secretField(element) !== undefined) return undefined;
  if (element instanceof HTMLInputElement) {
    return element.value === "" ? undefined : element.value;
  }
  if (element instanceof HTMLTextAreaElement) return element.value === "" ? undefined : element.value;
  if (element instanceof HTMLSelectElement) {
    const chosen = [...element.selectedOptions].map((o) => o.label.trim());
    return chosen.length === 0 ? undefined : chosen.join(", ");
  }
  if (element instanceof HTMLElement && element.isContentEditable) {
    const text = element.innerText.trim();
    return text === "" ? undefined : text;
  }
  const now = element.getAttribute("aria-valuenow") ?? undefined;
  return element.getAttribute("aria-valuetext") ?? now;
}

/**
 * One element as a lone outline node, without its children, as a list of
 * matches shows it. An element of no role of its own shows as `generic`.
 */
export function nodeOf(element: Element): OutlineNode {
  const role = roleOf(element) ?? "generic";
  const node: OutlineNode = {
    role,
    name: nameOf(element, role),
    props: propsOf(element, role),
    interactive: true,
    element,
    children: [],
  };
  const value = VALUE_ROLES.has(role) ? valueOf(element) : undefined;
  if (value !== undefined) node.value = value;
  return node;
}

/**
 * Whether the walk shows the element: the page renders it (a host's child
 * that no slot takes is not rendered), neither it nor an element that
 * renders it hides its contents, and it is not `visibility: hidden` itself.
 */
export function isShown(element: Element): boolean {
  for (let at: Element | null = element; at !== null; ) {
    if (hidesContents(at)) return false;
    const parent = renderedParent(at);
    if (parent === "unrendered") return false;
    at = parent;
  }
  return !isInvisible(element);
}

/** The walk leaves out the element and all it holds: `display: none`, `aria-hidden`, never page content. */
export function hidesContents(element: Element): boolean {
  if (SKIPPED.has(element.localName) || element.getAttribute("aria-hidden") === "true") return true;
  if (element instanceof HTMLInputElement && element.type === "hidden") return true;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return !style || style.display === "none";
}

/** `visibility: hidden`: the element is not shown, though a child of it may be. */
export function isInvisible(element: Element): boolean {
  const visibility = element.ownerDocument.defaultView?.getComputedStyle(element)?.visibility;
  return visibility === "hidden" || visibility === "collapse";
}
