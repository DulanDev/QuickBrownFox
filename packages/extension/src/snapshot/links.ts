/** A page's links with their URLs, for `get links`. Runs in the page. */
import { MAX_LINK_URL_CHARS, type Link } from "@quickbrownfox/protocol";
import { textOf } from "./locate.ts";
import { renderedElements } from "./rendered.ts";
import { hidesContents, isInvisible, isShown, nodeOf } from "./walk.ts";

export interface PageLinks {
  /** In page order. The same link several times in a row is there once. */
  links: Link[];
  /** How many links shown are not in `links`, as `pageUrl` gives no URL for them. */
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
    const text = linkText(element);
    const last = links.at(-1);
    if (last?.url !== url || last.text !== text) links.push({ text, url });
  }
  return { links, leftOut };
}

/** The URL a link shown opens, or undefined if it isn't one, isn't shown, or `get links` would leave it out. */
export function shownLinkUrl(element: Element): string | undefined {
  const href = hrefOf(element);
  return href === undefined || !isLinkShown(element) ? undefined : pageUrl(href, element.ownerDocument.URL);
}

/**
 * The link's name, as the Snapshot gives it, or else the text it shows: names
 * leave out what a web component inside the link renders.
 */
function linkText(element: Element): string {
  return nodeOf(element).name || textOf(element).replace(/\s+/g, " ").trim();
}

/** Where a link goes, as the browser resolves it (as written, if it can't), or undefined if the element is no link. */
function hrefOf(element: Element): string | undefined {
  if (element instanceof HTMLAnchorElement || element instanceof HTMLAreaElement) return element.hasAttribute("href") ? element.href : undefined;
  // A link inside an SVG image, such as a chart's: its href is as written.
  if (!(element instanceof SVGAElement) || !(element.hasAttribute("href") || element.hasAttributeNS(XLINK, "href"))) return undefined;
  const written = element.href.baseVal;
  return URL.canParse(written, element.baseURI) ? new URL(written, element.baseURI).href : written;
}

const XLINK = "http://www.w3.org/1999/xlink";

/** The element's own box or, for an image map's area, the image that shows it: an area has no box of its own. */
function isLinkShown(element: Element): boolean {
  if (!(element instanceof HTMLAreaElement)) return !hidesContents(element) && !isInvisible(element);
  if (element.getAttribute("aria-hidden") === "true") return false;
  const map = element.closest("map");
  const tree = element.getRootNode() as Document | ShadowRoot;
  const names = [map?.name, map?.id].filter((name) => name).map((name) => `#${name}`);
  return [...tree.querySelectorAll<HTMLImageElement>("img[usemap]")].some((image) => names.includes(image.useMap) && isShown(image));
}

/**
 * `href` if it opens an `http(s)` page, and isn't only a jump within `page`,
 * which shows the link, broken, or too long to list. A fragment is a jump,
 * unless it looks like a route of a one-page app, such as `#/jobs/7`.
 */
function pageUrl(href: string, page: string): string | undefined {
  if (!/^https?:/.test(href) || href.length > MAX_LINK_URL_CHARS || !URL.canParse(href)) return undefined;
  const [target, fragment] = splitFragment(href);
  const jumps = fragment !== undefined && !/^!|\//.test(fragment) && target === splitFragment(page)[0];
  return jumps ? undefined : href;
}

function splitFragment(url: string): [string, string | undefined] {
  const at = url.indexOf("#");
  return at === -1 ? [url, undefined] : [url.slice(0, at), url.slice(at + 1)];
}
