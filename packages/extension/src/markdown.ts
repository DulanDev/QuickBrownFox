/** The part of a page's Markdown that one `page.markdown` call returns. Pure, so it can be tested on its own. */
import type { PartInside, TextPart } from "@quickbrownfox/protocol";
import { textPart } from "./parts.ts";

/** The longest table header a part repeats. */
const MAX_OPENING_CHARS = 1_000;

/**
 * The part of `markdown` that starts at `offset`, at most `max` characters,
 * and the code block or table it starts inside of, if it does. No part starts
 * or ends between a `\` and the sign it escapes: the sign would then read as
 * the output's own.
 */
export function markdownPart(markdown: string, offset: number, max: number): TextPart & { inside?: PartInside } {
  const start = splitsEscape(markdown, offset) ? offset - 1 : offset;
  const part = textPart(markdown, start, max);
  const end = (part.offset ?? 0) + part.text.length;
  if (part.text.length > 1 && splitsEscape(markdown, end)) {
    part.text = part.text.slice(0, -1);
    part.cut++;
  }
  const inside = insideOf(markdown, part.offset ?? 0);
  return inside === undefined ? part : { ...part, inside };
}

/** Whether a `\` just before `at` escapes what is there: it does unless it is escaped itself. */
function splitsEscape(text: string, at: number): boolean {
  if (at >= text.length) return false;
  let backslashes = 0;
  while (text[at - 1 - backslashes] === "\\") backslashes++;
  return backslashes % 2 === 1;
}

/** What may stand before a block on its line: the marks of the quotes and lists it is in. */
const MARKS = /^(?:>(?: |$)|\s+|- |\d{1,9}\. )*/;

/**
 * The code block or table that goes on at `at`. The text is our own writing
 * (`snapshot/markdown.ts`), so a line that looks like a fence or a row is one:
 * a page's own would be escaped.
 */
function insideOf(markdown: string, at: number): PartInside | undefined {
  // A part that starts with a line break starts with the line after it.
  const from = markdown[at] === "\n" ? at + 1 : at;
  let block: { kind: "code"; opening: string; fence: string } | { kind: "table"; lines: string[] } | undefined;
  let start = 0;
  for (const line of markdown.slice(0, lineEnd(markdown, from)).split("\n")) {
    const marks = MARKS.exec(line)![0];
    const rest = line.slice(marks.length);
    // The line that `from` is on is the last one here.
    const isLast = start + line.length >= from;
    if (block?.kind === "code") {
      if (isLast) return { kind: "code", opening: block.opening };
      if (rest === block.fence) block = undefined;
    } else {
      const fence = /^(`{3,})[^`]*$/.exec(rest)?.[1];
      if (fence !== undefined) {
        block = { kind: "code", opening: indented(marks) + rest, fence };
        if (isLast && from > start) return { kind: "code", opening: block.opening };
      } else if (rest.startsWith("|")) {
        const lines: string[] = block?.lines ?? [];
        if (isLast) return lines.length < 2 ? undefined : { kind: "table", ...openingOf(lines) };
        if (lines.length < 2) lines.push(indented(marks) + rest);
        block = { kind: "table", lines };
      } else {
        block = undefined;
      }
    }
    start += line.length + 1;
  }
  return undefined;
}

function openingOf(lines: readonly string[]): { opening?: string } {
  const opening = lines.join("\n");
  return opening.length > MAX_OPENING_CHARS ? {} : { opening };
}

/** The marks as they are on a block's later lines: a list's mark is only on the first. */
function indented(marks: string): string {
  return marks.replace(/[^>]/g, " ");
}

function lineEnd(text: string, at: number): number {
  const end = text.indexOf("\n", at);
  return end === -1 ? text.length : end;
}
