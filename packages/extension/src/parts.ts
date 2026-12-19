/**
 * A long read, one part at a time: the part of a text or of a list that starts
 * at an offset and fits the cap. Pure, so it can be tested on its own.
 *
 * Every part says where it starts, so the next one starts at that offset plus
 * the part's length: read that way, the parts join up to the whole.
 */
import type { TextPart, TextResult } from "@quickbrownfox/protocol";

/** The part of `text` that starts at `offset`, at most `max` characters, and how much is left after it. */
export function textPart(text: string, offset: number, max: number): TextPart {
  const start = partStart(text, offset);
  return { offset: start, ...capText(text.slice(start), max) };
}

/** Where a part really starts: at most the text's end, and never inside a surrogate pair. */
function partStart(text: string, offset: number): number {
  if (offset >= text.length) return text.length;
  const insidePair = /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(Math.max(0, offset - 1), offset + 1));
  return insidePair ? offset - 1 : offset;
}

/** `text`, cut at `max` characters if longer, and how much was cut. */
export function capText(text: string, max: number): TextResult {
  const kept = text.length > max ? cutText(text, max) : text;
  return { text: kept, cut: text.length - kept.length };
}

/** The start of `text`, ending at a line break if one is near, and never inside a surrogate pair. */
function cutText(text: string, max: number): string {
  let end = max;
  const lineEnd = text.lastIndexOf("\n", max);
  if (lineEnd > max / 2) end = lineEnd;
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end--;
  return text.slice(0, end);
}

/**
 * A select's chosen options from the `offset`th on, as many as fit in `max`
 * characters written one per line, and how many are left. One too long by
 * itself loses its end, so that the list always gets past it.
 */
export function optionsPart(chosen: readonly string[], offset: number, max: number): { offset: number; selected: string[]; cut: number } {
  const start = Math.min(offset, chosen.length);
  const rest = chosen.slice(start).map((option) => cutEnd(option, max));
  const selected = rest.slice(0, howManyFit(rest, max));
  return { offset: start, selected, cut: rest.length - selected.length };
}

/** How many of `lines`, from the first, fit in `max` characters with a line break between each two. */
export function howManyFit(lines: readonly string[], max: number): number {
  let length = -1;
  const tooFar = lines.findIndex((line) => (length += 1 + line.length) > max);
  return tooFar === -1 ? lines.length : tooFar;
}

/** One line of a list, its end replaced by `…` if it is longer than `max`, never inside a surrogate pair. */
export function cutEnd(line: string, max: number): string {
  return line.length <= max ? line : `${line.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
