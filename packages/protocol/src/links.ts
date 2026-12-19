/** A page's links, as `page.links` returns them. */
import type { TabParams, Target } from "./methods.ts";

export interface LinksParams extends TabParams {
  /** Only the links in this element, itself included; the whole page's if left out. */
  target?: Target;
}

export interface Link {
  /** The link's accessible name, as the Snapshot gives it. Empty if it has none. */
  text: string;
  /** Its absolute `http(s)` URL, its secrets redacted. */
  url: string;
}

export interface LinksResult {
  /** The first links, in page order, as many as the extension's cap lets through. */
  links: Link[];
  /** How many links there are in all, in `links` or not. */
  total: number;
  /** How many links shown are not in the list: they run a script, jump within the page, or don't open an `http(s)` page. */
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
