/**
 * How the console hook turns what the page logged into text: the arguments of
 * a `console` call as the console would show them, and where the call came
 * from. Pure, so it can be tested on its own, and it never throws, whatever
 * the page passes.
 */
import { MAX_CONSOLE_SOURCE_CHARS, MAX_CONSOLE_TEXT_CHARS } from "@quickbrownfox/protocol";

/** A `console.log` call's arguments as one line of text, with `%s`-style substitutions filled in, cut at MAX_CONSOLE_TEXT_CHARS. */
export function formatArgs(args: readonly unknown[]): string {
  let rest = 0;
  const parts: string[] = [];
  const first = args[0];
  if (typeof first === "string") {
    rest = 1;
    parts.push(
      first.replace(/%([sdifoOc%])/g, (spec, kind: string) => {
        if (kind === "%") return "%";
        if (rest >= args.length) return spec;
        const value = args[rest++];
        switch (kind) {
          case "c":
            return "";
          case "d":
          case "i":
            return String(Math.trunc(toNumber(value)));
          case "f":
            return String(toNumber(value));
          default:
            return describe(value);
        }
      }),
    );
  }
  for (let i = rest; i < args.length; i++) parts.push(describe(args[i]));
  return cut(parts.join(" "), MAX_CONSOLE_TEXT_CHARS);
}

/** Where a call came from, `url:line:column`, from a stack: the first frame of the page's own code, if there is one. */
export function sourceOf(stack: string | undefined): string | undefined {
  for (const line of (stack ?? "").split("\n")) {
    const match = /@(.+):(\d+):(\d+)$/.exec(line);
    if (match && !match[1]!.startsWith("moz-extension:")) return cut(`${match[1]}:${match[2]}:${match[3]}`, MAX_CONSOLE_SOURCE_CHARS);
  }
  return undefined;
}

/** One value as the console shows it, never throwing. */
export function describe(value: unknown): string {
  try {
    switch (typeof value) {
      case "string":
        return value;
      case "function":
        return "function";
      case "symbol":
        return value.toString();
      case "object": {
        if (value === null) return "null";
        if (Object.prototype.toString.call(value) === "[object Error]") {
          const { name, message } = value as { name?: unknown; message?: unknown };
          return `${String(name ?? "Error")}: ${String(message ?? "")}`;
        }
        return JSON.stringify(value) ?? tag(value);
      }
      default:
        return String(value);
    }
  } catch {
    return tag(value);
  }
}

function tag(value: unknown): string {
  try {
    return Object.prototype.toString.call(value);
  } catch {
    return "[object]";
  }
}

function toNumber(value: unknown): number {
  try {
    return Number(value);
  } catch {
    return Number.NaN;
  }
}

/** Text cut to at most `max` characters, with an ellipsis, never between the halves of a surrogate pair. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end--;
  return `${text.slice(0, end)}…`;
}
