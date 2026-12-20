/** A page's links, as `page.links` returns them. */
import type { TabParams, Target } from "./methods.ts";
import type { PartParams, PartResult } from "./parts.ts";

export interface LinksParams extends TabParams, PartParams {
  /** Only the links in this element, itself included; the whole page's if left out. */
  target?: Target;
}

/** The longest URL listed: a longer one opens nothing on most servers, and would fill the output by itself. */
export const MAX_LINK_URL_CHARS = 10_000;

export interface Link {
  /** The link's accessible name, as the Snapshot gives it, or else the text it shows. Empty if it has neither. */
  text: string;
  /** Its absolute `http(s)` URL, its secrets redacted, at most MAX_LINK_URL_CHARS long before that. */
  url: string;
}

export interface LinksResult extends PartResult {
  /** The links from the offset on, in page order, as many as the extension's cap lets through. */
  links: Link[];
  /** How many links there are in all, in `links` or not. */
  total: number;
  /** How many links shown are not in the list: a script, a jump within the page, not `http(s)`, or a URL that is broken or too long. */
  leftOut: number;
}

/**
 * A link as its line in the output. A URL holds no spaces, so it is always the
 * line's last word. A quote or backslash in it is percent-encoded, as a
 * command line gives them a meaning of their own: `goto` takes it as it stands.
 */
export function describeLink({ text, url }: Link): string {
  const written = url.replaceAll("'", "%27").replaceAll("\\", "%5C");
  return text === "" ? written : `${text} — ${written}`;
}
