/**
 * Targets: how an agent names an element in a command. A target is a Ref
 * from a Snapshot (`e12`), a locator (`getByRole('button', {name: 'Go'})`,
 * `getByLabel`, `getByText`, `getByPlaceholder`), or else a CSS selector.
 * The parser checks a target before any step runs (ADR 0004); at run time it
 * becomes the `Target` the extension looks up.
 */
import { isRef, type LocatorTarget, type Target } from "@quickbrownfox/protocol";
import { parse as parseCss } from "css-what";
import { ParseError } from "./parse.ts";
import type { Session } from "./session.ts";

/** What `help targets` says. Each command that takes a target points here. */
export const TARGETS_HELP = [
  "A command that takes a <target> names one element in the current tab, in one of these ways:",
  "",
  "  e12                                      the element with that Ref, from the latest snapshot",
  "  getByRole('button', {name: 'Go'})        an element by its ARIA role and accessible name, as the",
  "                                           snapshot shows them: `- button \"Go\"`. The name is optional.",
  "  getByLabel('Email')                      a field by its label",
  "  getByText('Sign in')                     the innermost element whose text holds that text",
  "  getByPlaceholder('Search')               a field by its placeholder text",
  "  'form button[type=submit]'               anything else is a CSS selector. Quote it if it has spaces.",
  "",
  "Names and text match as a case-insensitive part of the element's, with white space squeezed.",
  "Add {exact: true} to match the whole text, case included: getByText('Sign in', {exact: true}).",
  "Strings take single or double quotes; write \\' or \\\" for a quote inside one.",
  "Hidden elements never match.",
  "",
  "A target that matches no element fails: take a snapshot to see what is on the page. A target that",
  "matches several elements fails and lists them, each with a Ref, so you can name the one you mean;",
  "`get count <target>` is the one command where several matches are fine.",
  "",
  "A Ref is good only on the page that gave it: once its element is removed, or the tab goes to",
  'another page, it fails with "e12 is gone; take a new snapshot". It never falls back to another element.',
  "A Ref inside an iframe starts with the frame, such as f1e3: it is gone once that frame loads another",
  "page or reloads, while the rest of the page's Refs keep working. Locators and CSS selectors also",
  "match inside iframes on the page's own Site.",
  "Refs, locators and CSS selectors reach inside shadow roots, open and closed, and a CSS selector's",
  "combinators cross shadow boundaries, as the snapshot shows the page: 'my-card button' works.",
].join("\n");

/** What a command's help says about targets. */
export const SEE_TARGETS = "Run `help targets` for the ways to name an element.";

/** The locator functions, and the options each takes. */
const LOCATORS = {
  getByRole: { kind: "role", options: ["name", "exact"] },
  getByLabel: { kind: "label", options: ["exact"] },
  getByText: { kind: "text", options: ["exact"] },
  getByPlaceholder: { kind: "placeholder", options: ["exact"] },
} as const;

type LocatorName = keyof typeof LOCATORS;

/** The ARIA roles (WAI-ARIA 1.2, with `generic`) a `getByRole` may name. */
const ROLES = new Set([
  "alert", "alertdialog", "application", "article", "banner", "blockquote", "button", "caption", "cell",
  "checkbox", "code", "columnheader", "combobox", "complementary", "contentinfo", "definition", "deletion",
  "dialog", "directory", "document", "emphasis", "feed", "figure", "form", "generic", "grid", "gridcell",
  "group", "heading", "img", "insertion", "link", "list", "listbox", "listitem", "log", "main", "mark",
  "marquee", "math", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "meter",
  "navigation", "none", "note", "option", "paragraph", "presentation", "progressbar", "radio", "radiogroup",
  "region", "row", "rowgroup", "rowheader", "scrollbar", "search", "searchbox", "separator", "slider",
  "spinbutton", "status", "strong", "subscript", "superscript", "switch", "tab", "table", "tablist",
  "tabpanel", "term", "textbox", "time", "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem",
]);

/**
 * Reads a target, as `parseTarget` does, without the document a Ref needs.
 * Throws a `ParseError` for a malformed one, before any step runs.
 */
export function parseTarget(command: string, word: string): Target {
  const fail = (message: string): never => {
    throw new ParseError(`${command}: ${message}. ${SEE_TARGETS}`);
  };
  if (isRef(word)) return { kind: "ref", ref: word };
  if (/^(?:f\d+)?e\d+$/.test(word)) fail(`"${word}" is not a Ref: Refs start at e1, and frames at f1`);
  if (word.startsWith("getBy")) return parseLocator(word, fail);
  if (word.trim() === "") fail("the target is empty");
  try {
    parseCss(word);
  } catch {
    fail(`"${word}" is not a valid CSS selector`);
  }
  return { kind: "css", selector: word };
}

/** Rejects a word that is not a target, before any step runs. */
export function checkTarget(command: string, word: string): void {
  parseTarget(command, word);
}

/** The target a checked word names, for the Session's current tab. */
export function toTarget(session: Session, tabId: number, word: string): Target {
  const target = parseTarget("target", word);
  if (target.kind !== "ref") return target;
  const frame = /^f\d+/.exec(target.ref)?.[0];
  const document = session.snapshotDocument(tabId, frame);
  return { ...target, ...(document !== undefined ? { document } : {}) };
}

/**
 * Reads `getByX('text', {option: value, …})`, a small part of JavaScript's
 * syntax: strings in single or double quotes with backslash escapes, and
 * options whose values are strings or true and false.
 */
function parseLocator(word: string, fail: (message: string) => never): LocatorTarget {
  const name = /^getBy\w*/.exec(word)![0];
  if (!Object.hasOwn(LOCATORS, name)) {
    fail(`unknown locator ${name}: use ${Object.keys(LOCATORS).slice(0, -1).join(", ")} or getByPlaceholder`);
  }
  const locator = LOCATORS[name as LocatorName];
  let i = name.length;

  const space = () => {
    while (i < word.length && /\s/.test(word[i]!)) i++;
  };
  const at = (char: string) => {
    space();
    return word[i] === char;
  };
  const expect = (char: string, message: string) => {
    if (!at(char)) fail(message);
    i++;
  };
  const string = (): string | undefined => {
    space();
    const quote = word[i];
    if (quote !== "'" && quote !== '"') return undefined;
    let text = "";
    for (i++; i < word.length; i++) {
      const char = word[i]!;
      if (char === quote) {
        i++;
        return text;
      }
      if (char === "\\" && i + 1 < word.length) text += word[++i];
      else text += char;
    }
    return fail(`unclosed ${quote} quote in ${name}(…)`);
  };
  const ident = (): string | undefined => {
    space();
    const found = /^[A-Za-z_$][\w$]*/.exec(word.slice(i));
    if (!found) return undefined;
    i += found[0].length;
    return found[0];
  };

  expect("(", `${name} needs its arguments in parentheses, such as ${name}('…')`);
  const what = locator.kind === "role" ? "a role" : "some text";
  if (at(")")) fail(`${name} needs ${what}`);
  const first = string();
  if (first === undefined) fail(`${name} needs ${what}: quote the ${locator.kind === "role" ? "role" : "text"}, as in ${name}('…')`);
  if (first === "") fail(`${name} needs ${what}`);

  const options: Record<string, string | boolean> = {};
  if (at(",")) {
    i++;
    if (!at("{")) fail(`${name} takes ${locator.kind === "role" ? "a role" : "text"} and then options in {…}`);
    i++;
    while (!at("}")) {
      if (i >= word.length) fail(`missing } in ${name}(…)`);
      const key = string() ?? ident();
      if (key === undefined) fail(`${name}: expected an option name in {…}`);
      if (!(locator.options as readonly string[]).includes(key!)) {
        fail(`${name} takes no option "${key}": its options are ${locator.options.join(", ")}`);
      }
      if (key! in options) fail(`${name}: ${key} given twice`);
      expect(":", `${name}: expected : after ${key}`);
      const quotedValue = string();
      const value = quotedValue ?? ident();
      if (key === "exact") {
        if (quotedValue !== undefined || (value !== "true" && value !== "false")) fail(`${name}: exact must be true or false`);
        options.exact = value === "true";
      } else {
        if (quotedValue === undefined) fail(`${name}: ${key} must be a quoted string`);
        options[key!] = quotedValue!;
      }
      if (at(",")) i++;
      else if (!at("}")) {
        if (i >= word.length) fail(`missing } in ${name}(…)`);
        fail(`${name}: expected , or } in {…}`);
      }
    }
    i++;
  }
  if (!at(")")) {
    if (i >= word.length) fail(`missing ) in ${name}(…)`);
    fail(`${name} takes ${locator.kind === "role" ? "a role" : "text"} and then options in {…}`);
  }
  i++;
  space();
  if (i < word.length) fail(`unexpected "${word.slice(i)}" after ${name}(…)`);

  const exact = typeof options.exact === "boolean" ? { exact: options.exact } : {};
  if (locator.kind === "role") {
    if (!ROLES.has(first!)) fail(`"${first}" is not an ARIA role, such as button, link, textbox or heading`);
    return { kind: "role", role: first!, ...(typeof options.name === "string" ? { name: options.name } : {}), ...exact };
  }
  return { kind: locator.kind, text: first!, ...exact };
}
