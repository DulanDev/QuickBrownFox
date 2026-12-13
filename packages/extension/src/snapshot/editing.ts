/**
 * Changing the text of a field or editor as a user's typing would, so that
 * the page's framework sees it. An input's or textarea's value goes through
 * the browser's own setter, around anything the page put on the element
 * (React tracks values there), with `beforeinput` and `input` around it. An
 * editor (contenteditable) is changed through the browser's own editing
 * commands, so its `beforeinput` and `input` are the browser's.
 */

/** A field that holds typed text. */
export type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Input types that hold text a user types. */
const TEXT_TYPES = new Set(["text", "search", "email", "url", "tel", "password"]);
/** Input types that take typed text only in one form, such as a number or a date. */
const FORMATTED_TYPES = new Set(["number", "date", "time", "datetime-local", "month", "week"]);

/** The element as a field that holds typed text, if it is one. */
export function textField(element: Element): TextField | undefined {
  if (element instanceof HTMLTextAreaElement) return element;
  if (element instanceof HTMLInputElement && (TEXT_TYPES.has(element.type) || FORMATTED_TYPES.has(element.type))) return element;
  return undefined;
}

/** A number or date field, which takes its value whole. */
export function isFormatted(field: TextField): boolean {
  return field instanceof HTMLInputElement && FORMATTED_TYPES.has(field.type);
}

/** The outermost contenteditable element the element is in, if it is in one. */
export function editingHost(element: Element): HTMLElement | undefined {
  if (!(element instanceof HTMLElement) || !element.isContentEditable) return undefined;
  let host = element;
  while (host.parentElement?.isContentEditable) host = host.parentElement;
  return host;
}

/** Sets a field's value through the browser's own setter, whatever the page put on the element. */
function setValue(field: TextField, value: string): void {
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
}

/** Why a formatted field would not take a text. */
export type Rejected = { failed: "rejected"; type: string };

/**
 * Replaces all of a field's text: `beforeinput`, the new value, `input`,
 * then `change`. A number or date field that would drop the text fails before
 * any event fires. If the page cancels `beforeinput`, nothing changes.
 */
export function replaceFieldText(field: TextField, text: string): Rejected | undefined {
  const before = field.value;
  if (isFormatted(field)) {
    setValue(field, text);
    const taken = field.value === text;
    setValue(field, before);
    if (!taken) return { failed: "rejected", type: field.type };
  }
  if (!edit(field, text === "" ? "deleteContentBackward" : "insertText", text === "" ? null : text, () => setValue(field, text))) return undefined;
  field.dispatchEvent(new Event("change", { bubbles: true }));
  return undefined;
}

/**
 * Replaces all of an editor's content: all of it is selected, then the
 * browser's insert command types over it. If the command does nothing, the
 * text replaces the content, with synthetic events.
 */
export function replaceEditorText(host: HTMLElement, text: string): void {
  const doc = host.ownerDocument;
  const selection = doc.getSelection();
  if (selection !== null) {
    const range = doc.createRange();
    range.selectNodeContents(host);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  const done = text === "" ? doc.execCommand("delete") : doc.execCommand("insertText", false, text);
  if (done) return;
  edit(host, text === "" ? "deleteContentBackward" : "insertText", text === "" ? null : text, () => host.replaceChildren(doc.createTextNode(text)));
}

/**
 * Types `text` where the caret is, over any selection, as one key does:
 * a character, or a line break (`insertLineBreak`). A field at its
 * `maxlength` takes nothing more.
 */
export function insertAtCaret(element: TextField | HTMLElement, text: string, inputType = "insertText"): void {
  const field = textField(element);
  if (field === undefined) {
    const doc = element.ownerDocument;
    const command = inputType === "insertText" ? doc.execCommand("insertText", false, text) : doc.execCommand("insertParagraph");
    if (!command) edit(element, inputType, text, () => element.append(text));
    return;
  }
  const [start, end] = selectionOf(field);
  if (field.maxLength >= 0 && field.value.length - (end - start) + text.length > field.maxLength) return;
  splice(field, start, end, text, inputType);
}

/** Deletes the selection, or else the character before the caret (`backward`) or after it, as Backspace and Delete do. */
export function deleteAtCaret(element: TextField | HTMLElement, backward: boolean): void {
  const field = textField(element);
  if (field === undefined) {
    element.ownerDocument.execCommand(backward ? "delete" : "forwardDelete");
    return;
  }
  let [start, end] = selectionOf(field);
  if (start === end) {
    // One character, a surrogate pair kept whole.
    if (backward) start = Math.max(0, start - ([...field.value.slice(0, start)].at(-1)?.length ?? 0));
    else end = Math.min(field.value.length, end + ([...field.value.slice(end)][0]?.length ?? 0));
  }
  if (start === end) return;
  splice(field, start, end, "", backward ? "deleteContentBackward" : "deleteContentForward");
}

/** Moves the caret in a field: one character left or right, or to the start or end. */
export function moveCaret(field: TextField, to: "left" | "right" | "start" | "end"): void {
  if (!hasSelection(field)) return;
  const [start, end] = selectionOf(field);
  const at = { left: start === end ? Math.max(0, start - 1) : start, right: start === end ? Math.min(field.value.length, end + 1) : end, start: 0, end: field.value.length }[to];
  field.setSelectionRange(at, at);
}

/** Selects all of a field's or editor's text, as Control+a does. */
export function selectAll(element: TextField | HTMLElement): void {
  const field = textField(element);
  if (field !== undefined) field.select();
  else element.ownerDocument.getSelection()?.selectAllChildren(element);
}

/** Puts the caret after the last character of a field or editor. */
export function caretToEnd(element: TextField | HTMLElement): void {
  const field = textField(element);
  if (field !== undefined) {
    if (hasSelection(field)) field.setSelectionRange(field.value.length, field.value.length);
    return;
  }
  const selection = element.ownerDocument.getSelection();
  selection?.selectAllChildren(element);
  selection?.collapseToEnd();
}

/** Replaces the field's text from `start` to `end` with `text`, and leaves the caret after it. */
function splice(field: TextField, start: number, end: number, text: string, inputType: string): void {
  const value = field.value.slice(0, start) + text + field.value.slice(end);
  edit(field, inputType, text === "" ? null : text, () => {
    setValue(field, value);
    if (hasSelection(field)) field.setSelectionRange(start + text.length, start + text.length);
  });
}

/** Fires `beforeinput`; unless the page cancels it, makes the change and fires `input`. False if cancelled. */
function edit(element: HTMLElement, inputType: string, data: string | null, change: () => void): boolean {
  if (!element.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, inputType, data }))) return false;
  change();
  element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType, data }));
  return true;
}

/** Whether the field has a caret and selection: an email field, for one, doesn't. */
function hasSelection(field: TextField): boolean {
  return field.selectionStart !== null;
}

/** The field's selection, or the end of its text if it has none. */
function selectionOf(field: TextField): [number, number] {
  if (!hasSelection(field)) return [field.value.length, field.value.length];
  return [field.selectionStart!, field.selectionEnd!];
}
