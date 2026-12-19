/** The cap on the links one `page.links` call returns. Pure, so it can be tested on its own. */
import { describeLink, type Link } from "@quickbrownfox/protocol";

/**
 * The first of `links`, as many as fit in `max` characters written one per
 * line: the cut falls between two links, never in a URL. A link too long by
 * itself loses the end of its text, so that the list always gets past it:
 * `max` leaves room for the longest URL, MAX_LINK_URL_CHARS.
 */
export function capLinks(links: readonly Link[], max: number): Link[] {
  const kept: Link[] = [];
  let length = 0;
  for (const whole of links) {
    const link = fitText(whole, max);
    length += describeLink(link).length + (kept.length === 0 ? 0 : 1);
    if (length > max) break;
    kept.push(link);
  }
  return kept;
}

/** The link with its text cut to fit a line of `max` characters. */
function fitText(link: Link, max: number): Link {
  const over = describeLink(link).length - max;
  if (over <= 0) return link;
  // Never half of a surrogate pair.
  const start = link.text.slice(0, Math.max(0, link.text.length - over - 1)).replace(/[\uD800-\uDBFF]$/, "");
  return { ...link, text: `${start}…` };
}
