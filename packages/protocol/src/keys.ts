/**
 * Key names for `press`, such as `Enter`, `Shift+Tab` or `Control+a`. The
 * Daemon checks them before any step runs (ADR 0004); the extension checks
 * them again, whatever the Daemon sends.
 */

/** One key press: the key, as KeyboardEvent's `key`, `code` and legacy `keyCode` give it, and the modifiers held. */
export interface KeyPress {
  key: string;
  code: string;
  keyCode: number;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

/** The named keys, by name: `key`, `code`, `keyCode`. */
const NAMED: Record<string, [string, string, number]> = {
  Enter: ["Enter", "Enter", 13],
  Tab: ["Tab", "Tab", 9],
  Escape: ["Escape", "Escape", 27],
  Backspace: ["Backspace", "Backspace", 8],
  Delete: ["Delete", "Delete", 46],
  Insert: ["Insert", "Insert", 45],
  Space: [" ", "Space", 32],
  ArrowUp: ["ArrowUp", "ArrowUp", 38],
  ArrowDown: ["ArrowDown", "ArrowDown", 40],
  ArrowLeft: ["ArrowLeft", "ArrowLeft", 37],
  ArrowRight: ["ArrowRight", "ArrowRight", 39],
  Home: ["Home", "Home", 36],
  End: ["End", "End", 35],
  PageUp: ["PageUp", "PageUp", 33],
  PageDown: ["PageDown", "PageDown", 34],
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, [`F${i + 1}`, `F${i + 1}`, 112 + i]])),
};

/** Other names people write for keys. */
const ALIASES: Record<string, string> = { Esc: "Escape", Return: "Enter", Del: "Delete", Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight" };

const MODIFIERS: Record<string, "ctrl" | "shift" | "alt" | "meta"> = {
  control: "ctrl", ctrl: "ctrl", shift: "shift", alt: "alt", option: "alt", meta: "meta", cmd: "meta", command: "meta",
};

/** The key names as `help press` lists them. */
export const KEY_NAMES_HELP =
  "Keys: Enter, Tab, Escape, Backspace, Delete, Insert, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight,\n" +
  "Home, End, PageUp, PageDown, F1 to F12, or any one character, such as a, A, 5 or /. Names ignore case.\n" +
  "Modifiers go before the key, joined by +: Control (or Ctrl), Shift, Alt, Meta (or Cmd), such as\n" +
  "Shift+Tab, Control+a or Control+Shift+ArrowLeft.";

/** The key press a name such as `Control+a` stands for, or undefined if it names none. */
export function parseKey(text: string): KeyPress | undefined {
  if (typeof text !== "string" || text === "") return undefined;
  // "+" is a key too: `Control++`, or `+` alone.
  const keyName = text.endsWith("+") ? "+" : text.slice(text.lastIndexOf("+") + 1);
  const rest = text.slice(0, text.length - keyName.length);
  const modifierNames = rest === "" ? [] : rest.slice(0, -1).split("+");
  const press: KeyPress = { key: "", code: "", keyCode: 0, ctrl: false, shift: false, alt: false, meta: false };
  for (const name of modifierNames) {
    const modifier = MODIFIERS[name.toLowerCase()];
    if (modifier === undefined || press[modifier]) return undefined;
    press[modifier] = true;
  }
  const named = namedKey(keyName);
  if (named !== undefined) return { ...press, key: named[0], code: named[1], keyCode: named[2] };
  if ([...keyName].length !== 1) return undefined;
  return { ...press, ...characterKey(keyName) };
}

/** A named key, its name's case ignored. */
function namedKey(name: string): [string, string, number] | undefined {
  const lower = name.toLowerCase();
  if (name.length === 1) return undefined;
  const found = Object.keys(NAMED).find((n) => n.toLowerCase() === lower) ?? Object.entries(ALIASES).find(([a]) => a.toLowerCase() === lower)?.[1];
  return found === undefined ? undefined : NAMED[found];
}

/** The `key`, `code` and `keyCode` a character's key gives: a US layout's, where it has one. */
export function characterKey(char: string): { key: string; code: string; keyCode: number } {
  if (/^[a-z]$/i.test(char)) return { key: char, code: `Key${char.toUpperCase()}`, keyCode: char.toUpperCase().charCodeAt(0) };
  if (/^\d$/.test(char)) return { key: char, code: `Digit${char}`, keyCode: char.charCodeAt(0) };
  if (char === " ") return { key: " ", code: "Space", keyCode: 32 };
  return { key: char, code: "", keyCode: 0 };
}
