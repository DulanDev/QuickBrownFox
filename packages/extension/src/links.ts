/** The cap on the links one `page.links` call returns. Pure, so it can be tested on its own. */
import { describeLink, type Link } from "@quickbrownfox/protocol";

/**
 * The first of `links`, as many as fit in `max` characters written one per
 * line: the cut falls between two links, never in a URL. At least one, as a
 * list that stopped before a long link would never get past it: a link too
 * long by itself loses the end of its text.
 */
export function capLinks(links: readonly Link[], max: number): Link[] {
  const kept: Link[] = [];
  let length = 0;
  for (const whole of links) {
    const link = fitText(whole, max);
    length += describeLink(link).length + (kept.length === 0 ? 0 : 1);
    if (length > max && kept.length > 0) break;
    kept.push(link);
  }
  return kept;
}

/** The link with its text cut to fit a line of `max` characters, as far as its URL leaves room. */
function fitText(link: Link, max: number): Link {
  const over = describeLink(link).length - max;
  if (over <= 0 || link.text === "") return link;
  // Never half of a surrogate pair.
  const start = link.text.slice(0, Math.max(0, link.text.length - over - 1)).replace(/[\uD800-\uDBFF]$/, "");
  return { ...link, text: `${start}…` };
}
