/** A page as Markdown, as `page.markdown` returns it. */
import type { TextPart } from "./methods.ts";

/**
 * A code block or table that a part starts inside of. Its first line or lines
 * are in an earlier part, so without them this one would not read as what it is.
 */
export interface PartInside {
  kind: "code" | "table";
  /** The line that opens the code block, or the table's header: left out if it is too long to repeat. */
  opening?: string;
}

/** A part of the page's Markdown. `offset` counts characters of the whole, and none of `inside`. */
export interface MarkdownResult extends TextPart {
  /** What was read: the element asked for, the page's one main part, or the whole page. */
  read: "target" | "main" | "page";
  /** For a whole page: how many main parts it marks. 0 if none has any content. */
  mainParts?: number;
  inside?: PartInside;
}
