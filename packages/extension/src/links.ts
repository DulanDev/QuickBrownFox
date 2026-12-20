/** The part of a page's links that one `page.links` call returns. Pure, so it can be tested on its own. */
import { describeLink, MAX_LINK_URL_CHARS, redactUrl, type Link, type LinksResult } from "@quickbrownfox/protocol";
import { cutEnd, howManyFit } from "./parts.ts";

/**
 * The links from the `offset`th on that fit in `max` characters, the secrets
 * in their URLs redacted. A URL that grows past MAX_LINK_URL_CHARS once it is
 * redacted and written is left out like any other too long: it could fill the
 * cap by itself, and reading on would never get past it.
 */
export function linksPart(read: { links: readonly Link[]; leftOut: number }, offset: number, max: number): LinksResult {
  const links = read.links
    .map((link) => ({ text: redactUrl(link.text), url: redactUrl(link.url) }))
    .filter(({ url }) => describeLink({ text: "", url }).length <= MAX_LINK_URL_CHARS);
  const start = Math.min(offset, links.length);
  return {
    offset: start,
    links: capLinks(links.slice(start), max),
    total: links.length,
    leftOut: read.leftOut + read.links.length - links.length,
  };
}

/**
 * The first of `links`, as many as fit in `max` characters written one per
 * line: the cut falls between two links, never in a URL. A link too long by
 * itself loses the end of its text, so that the list always gets past it:
 * `max` leaves room for the longest URL, MAX_LINK_URL_CHARS.
 */
export function capLinks(links: readonly Link[], max: number): Link[] {
  const fitted = links.map((link) => fitText(link, max));
  return fitted.slice(0, howManyFit(fitted.map(describeLink), max));
}

/** The link with its text cut to fit a line of `max` characters. */
function fitText(link: Link, max: number): Link {
  const over = describeLink(link).length - max;
  return over <= 0 ? link : { ...link, text: cutEnd(link.text, Math.max(1, link.text.length - over)) };
}
