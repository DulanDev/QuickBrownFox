/**
 * Adds an entry to a JSON config that people also edit by hand: every other byte of it
 * stays, comments and trailing commas included. jsonc-parser only reads here: its own
 * `modify` moves the comment at the end of a line over to the entry added after it.
 */
import { parse, parseTree, type Node, type ParseError } from "jsonc-parser";
import { isDeepStrictEqual } from "node:util";

export type JsonObject = Record<string, unknown>;

/** A new config starts as this. So does an empty one, which Apps treat as having no settings. */
const EMPTY_CONFIG = "{}\n";

/** The config's contents, or undefined if it is not one JSON object. */
export function parseConfig(text: string): JsonObject | undefined {
  const errors: ParseError[] = [];
  const value: unknown = parse(text.trim() ? text : EMPTY_CONFIG, errors, { allowTrailingComma: true });
  return errors.length === 0 && isObject(value) ? value : undefined;
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The config with `value` added at `path`, after the entries already there. Undefined
 * when that can't be done safely: the config is broken, or holds something else there.
 */
export function addEntry(text: string, path: string[], value: unknown): string | undefined {
  const before = parseConfig(text);
  if (!before) return undefined;
  const source = text.trim() ? text : EMPTY_CONFIG;

  // Go down to the deepest object that exists, and add whatever is missing from there.
  let object = parseTree(source, [], { allowTrailingComma: true })!;
  let keys = path;
  for (let next = child(object, keys[0]!); next; next = child(object, keys[0]!)) {
    keys = keys.slice(1);
    if (next.type !== "object" || keys.length === 0) return undefined;
    object = next;
  }
  const added = insertProperty(source, object, keys[0]!, nest(keys.slice(1), value));

  // Never hand back a config that says anything more or less than it should.
  const after = parseConfig(added);
  return after && isDeepStrictEqual(after, withEntry(before, path, value)) ? added : undefined;
}

function child(object: Node, key: string): Node | undefined {
  return object.children?.find((property) => property.children?.[0]?.value === key)?.children?.[1];
}

const nest = (keys: string[], value: unknown): unknown =>
  keys.reduceRight((inner, key) => ({ [key]: inner }), value);

function withEntry(config: JsonObject, [key, ...rest]: string[], value: unknown): JsonObject {
  const inner = config[key!];
  return { ...config, [key!]: rest.length === 0 ? value : withEntry(isObject(inner) ? inner : {}, rest, value) };
}

function insertProperty(text: string, object: Node, key: string, value: unknown): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const unit = /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";
  const outer = indentAt(text, object.offset);
  const close = object.offset + object.length - 1;
  const last = object.children?.at(-1);
  const startsLine = last && text.slice(0, last.offset).endsWith(eol + indentAt(text, last.offset));
  const inner = startsLine ? indentAt(text, last.offset) : outer + unit;
  const property = eol + inner + `${JSON.stringify(key)}: ${JSON.stringify(value, null, unit)}`.replaceAll("\n", eol + inner);

  if (!last) {
    // Between what the braces hold, at most comments, and the closing brace on its own line.
    const contents = text.slice(0, close).trimEnd();
    return contents + property + eol + outer + text.slice(close);
  }

  const end = last.offset + last.length;
  const { comma, lineEnd } = afterProperty(text, end);
  const rest = text.slice(lineEnd);
  return (
    text.slice(0, end) +
    (comma ? "" : ",") +
    text.slice(end, lineEnd) +
    property +
    (comma ? "," : "") +
    (/^[ \t]*\}/.test(rest) ? eol + outer + rest.trimStart() : rest)
  );
}

/** The indentation of the line that holds this offset. */
function indentAt(text: string, offset: number): string {
  const line = text.slice(text.lastIndexOf("\n", offset - 1) + 1);
  return /^[ \t]*/.exec(line)![0];
}

/** One space, line break, comment or comma: all that can follow an object's last property. */
const AFTER_PROPERTY = /(?<break>\r?\n)|[ \t]+|(?<comment>\/\/[^\r\n]*|\/\*[^]*?\*\/)|(?<comma>,)/y;

/**
 * Looks past an object's last property: whether a trailing comma follows it, and where
 * the comments on its own line end. Those are about that property, so they stay with it.
 */
function afterProperty(text: string, end: number): { comma: boolean; lineEnd: number } {
  let comma = false;
  let lineEnd = end;
  let sameLine = true;
  AFTER_PROPERTY.lastIndex = end;
  for (let match = AFTER_PROPERTY.exec(text); match; match = AFTER_PROPERTY.exec(text)) {
    const found = match.groups!;
    if (found.break) sameLine = false;
    if (found.comma) comma = sameLine = true;
    if (found.comma || (found.comment && sameLine)) lineEnd = AFTER_PROPERTY.lastIndex;
  }
  return { comma, lineEnd };
}
