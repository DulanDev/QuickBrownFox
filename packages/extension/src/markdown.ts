/** The part of a page's Markdown that one `page.markdown` call returns. Pure, so it can be tested on its own. */
import type { PartInside, TextPart } from "@quickbrownfox/protocol";
import { textPart } from "./parts.ts";
import { blockAround, unitStart } from "./snapshot/markdown.ts";

/**
 * The part of `markdown` that starts at `offset`, at most `max` characters,
 * and the code block or table it starts inside of, if it does. No part starts
 * or ends inside code within a text, or between a `\` and the sign it
 * escapes: what the page wrote there would then read as the output's own.
 */
export function markdownPart(markdown: string, offset: number, max: number): TextPart & { inside?: PartInside } {
  const part = textPart(markdown, unitStart(markdown, offset), max);
  const start = part.offset ?? 0;
  const end = unitStart(markdown, start + part.text.length);
  // Something longer than the whole part is cut all the same, or reading on would never get past it.
  if (end > start) {
    part.cut += start + part.text.length - end;
    part.text = markdown.slice(start, end);
  }
  const inside = blockAround(markdown, start);
  return inside === undefined ? part : { ...part, inside };
}
