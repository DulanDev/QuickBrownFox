/** A page's links with their URLs, for `get links`. Runs in the page. */
import type { Link } from "@quickbrownfox/protocol";
import { renderedElements } from "./rendered.ts";
import { hidesContents, isInvisible, isShown, nodeOf } from "./walk.ts";

export interface PageLinks {
  /** In page order. The same link several times in a row is there once. */
  links: Link[];
  /** How many links shown are not in `links`: they open no other `http(s)` page. */
  leftOut: number;
}

/** The links shown in `root`, itself included, in the order the page renders them. */
export function readLinks(root: Element): PageLinks {
  const links: Link[] = [];
  let leftOut = 0;
  if (!isShown(root)) return { links, leftOut };
  for (const element of renderedElements(root, (e) => !hidesContents(e))) {
    const href = hrefOf(element);
    if (href === undefined || !isLinkShown(element)) continue;
    const url = pageUrl(href, element.ownerDocument.URL);
    if (url === undefined) {
      leftOut++;
      continue;
    }
    const text = nodeOf(element).name;
    const last = links.at(-1);
    if (last?.url !== url || last.text !== text) links.push({ text, url });
  }
  return { links, leftOut };
}

/** Where a link goes, as the browser resolves it, or undefined if the element is no link. */
function hrefOf(element: Element): string | undefined {
  if (element instanceof HTMLAnchorElement || element instanceof HTMLAreaElement) return element.hasAttribute("href") ? element.href : undefined;
  if (!(element instanceof SVGAElement)) return undefined;
  // A link inside an SVG image, such as a chart's: its href is as written.
  const written = element.href.baseVal;
  return URL.canParse(written, element.baseURI) ? new URL(written, element.baseURI).href : written;
}

/** The element's own box or, for an image map's area, the image that shows it: an area has no box of its own. */
function isLinkShown(element: Element): boolean {
  if (!(element instanceof HTMLAreaElement)) return !hidesContents(element) && !isInvisible(element);
  if (element.getAttribute("aria-hidden") === "true") return false;
  const map = element.closest("map");
  const tree = element.getRootNode() as Document | ShadowRoot;
  return map !== null && [...tree.querySelectorAll<HTMLImageElement>("img[usemap]")].some((image) => image.useMap === `#${map.name}` && isShown(image));
}

/**
 * `href` if it opens an `http(s)` page other than `page`, which shows the link.
 * A fragment only moves within the page, unless it is a route of a one-page
 * app, such as `#/jobs/7`.
 */
function pageUrl(href: string, page: string): string | undefined {
  if (!/^https?:/.test(href)) return undefined;
  const [target, fragment] = splitFragment(href);
  const jumps = fragment !== undefined && !/^[/!]/.test(fragment) && target === splitFragment(page)[0];
  return jumps ? undefined : href;
}

function splitFragment(url: string): [string, string | undefined] {
  const at = url.indexOf("#");
  return at === -1 ? [url, undefined] : [url.slice(0, at), url.slice(at + 1)];
}
