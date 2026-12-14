/**
 * What `eval` shows for the value a script gave: compact JSON, or, for a
 * value JSON would lose or can't hold, a short description of it. Pure, so it
 * can be tested on its own; the page engine calls it on the page's own value.
 *
 * The value comes from the page: it is told apart by what it holds, never by
 * `instanceof`, which fails across the page's and the extension's worlds.
 */
import type { EvalResult } from "@quickbrownfox/protocol";

/** The text of a result: its JSON, or its description. */
export function evalText(result: EvalResult): string {
  return "json" in result ? result.json : result.described;
}

/** `value` as `eval` shows it, cut at `max` characters. */
export function describeEvalResult(value: unknown, max: number): EvalResult {
  return cut(describe(value), max);
}

function describe(value: unknown): { json: string } | { described: string } {
  switch (typeof value) {
    case "undefined":
      return { described: "undefined" };
    case "number":
      return Number.isFinite(value) ? { json: JSON.stringify(value) } : { described: String(value) };
    case "bigint":
      return { described: `a BigInt, ${value}n` };
    case "symbol":
      return { described: `a symbol, ${value.toString()}` };
    case "function":
      return { described: value.name ? `a function, ${value.name}` : "a function" };
    case "object": {
      const described = value === null ? undefined : describeObject(value as Record<string, unknown>);
      if (described !== undefined) return { described };
    }
  }
  try {
    const json = JSON.stringify(value);
    // A toJSON may give undefined.
    return json === undefined ? { described: "undefined" } : { json };
  } catch (error) {
    return { described: `an object JSON can't hold: ${messageOf(error)}` };
  }
}

/** A description of an object whose JSON would say nothing useful, such as a node's `{}`; else undefined. */
function describeObject(value: Record<string, unknown>): string | undefined {
  if (value.window === value) return "the window";
  if (typeof value.nodeType === "number" && typeof value.nodeName === "string") return describeNode(value);
  const tag = Object.prototype.toString.call(value).slice(8, -1);
  if (tag === "Error") return `an error, ${String(value)}`;
  if ((tag === "Map" || tag === "Set") && typeof value.size === "number") {
    return `a ${tag} with ${value.size} ${value.size === 1 ? "entry" : "entries"}`;
  }
  return undefined;
}

function describeNode(node: Record<string, unknown>): string {
  if (node.nodeType === 9) return "the document";
  if (node.nodeType !== 1) return `a ${String(node.nodeName)} node`;
  const id = typeof node.id === "string" && node.id !== "" ? ` id=${JSON.stringify(node.id)}` : "";
  const name = typeof node.localName === "string" ? node.localName : String(node.nodeName).toLowerCase();
  return `an element, <${name}${id}>`;
}

function messageOf(error: unknown): string {
  try {
    return error instanceof Error || (typeof error === "object" && error !== null && "message" in error)
      ? String((error as { message: unknown }).message)
      : String(error);
  } catch {
    return "unknown error";
  }
}

/** The result, its text cut at `max` characters, never half a surrogate pair. */
function cut(result: { json: string } | { described: string }, max: number): EvalResult {
  const text = evalText(result);
  if (text.length <= max) return result;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]!) ? max - 1 : max;
  const kept = text.slice(0, end);
  return { ...("json" in result ? { json: kept } : { described: kept }), cutFrom: text.length };
}
