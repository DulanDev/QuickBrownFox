/**
 * The referrer of a tab the extension opens in place of one a page asked for.
 * `tabs.create` sends none, so a page's link would lose its own: this works
 * out the one Firefox would have sent, and adds it to the tab's request.
 */

/** Firefox's policy for a page that sets none. */
const DEFAULT_POLICY = "strict-origin-when-cross-origin";

const POLICIES = new Set([
  "no-referrer", "no-referrer-when-downgrade", "same-origin", "origin", "strict-origin",
  "origin-when-cross-origin", "strict-origin-when-cross-origin", "unsafe-url",
]);

/** Old names that `<meta name="referrer">` still takes. */
const OLD_NAMES: Record<string, string> = { never: "no-referrer", default: DEFAULT_POLICY, always: "unsafe-url", "origin-when-crossorigin": "origin-when-cross-origin" };

/** The last policy in a comma-separated list that Firefox knows, as it reads a header; undefined if it knows none. */
function knownPolicy(list: string | undefined): string | undefined {
  const names = (list ?? "").split(",").map((name) => name.trim().toLowerCase());
  return names.map((name) => OLD_NAMES[name] ?? name).findLast((name) => POLICIES.has(name));
}

/** What sets the referrer policy of a link, strongest first. */
export interface ReferrerPolicies {
  /** The policy its element or its page's markup sets, if any. */
  markup?: string;
  /** The page's `Referrer-Policy` header, "" if it sent none; undefined if that is not known. */
  header?: string;
}

/**
 * The `Referer` a link on the page at `from` sends to `to`, or undefined for
 * none. If the header is not known, another origin gets none, as the page may
 * have asked for that.
 */
export function referrerFor(from: string, to: string, { markup, header }: ReferrerPolicies): string | undefined {
  const source = new URL(from);
  const target = new URL(to);
  if (source.protocol !== "http:" && source.protocol !== "https:") return undefined;
  const policy = knownPolicy(markup) ?? (header === undefined ? "same-origin" : (knownPolicy(header) ?? DEFAULT_POLICY));
  const sameOrigin = source.origin === target.origin;
  const downgrade = source.protocol === "https:" && target.protocol !== "https:";
  const origin = `${source.origin}/`;
  source.username = "";
  source.password = "";
  source.hash = "";
  const full = source.href;
  switch (policy) {
    case "no-referrer":
      return undefined;
    case "same-origin":
      return sameOrigin ? full : undefined;
    case "origin":
      return origin;
    case "strict-origin":
      return downgrade ? undefined : origin;
    case "origin-when-cross-origin":
      return sameOrigin ? full : origin;
    case "no-referrer-when-downgrade":
      return downgrade ? undefined : full;
    case "unsafe-url":
      return full;
    default:
      return sameOrigin ? full : downgrade ? undefined : origin;
  }
}

/** How many pages' headers are kept for each tab. */
const MAX_PAGES = 50;

/** The `Referrer-Policy` header of each page that loaded in the tabs `watched` says, which a page's script can't read. */
export class ReferrerHeaders {
  private readonly tabs = new Map<number, Map<string, string>>();

  constructor(watched: (tabId: number) => boolean) {
    browser.webRequest.onHeadersReceived.addListener(
      ({ tabId, url, responseHeaders }) => {
        if (!watched(tabId)) return;
        const pages = this.tabs.get(tabId) ?? new Map<string, string>();
        this.tabs.set(tabId, pages);
        const values = (responseHeaders ?? []).filter((h) => h.name.toLowerCase() === "referrer-policy").map((h) => h.value ?? "");
        pages.delete(pageOf(url));
        pages.set(pageOf(url), values.join(","));
        if (pages.size > MAX_PAGES) pages.delete(pages.keys().next().value!);
      },
      { urls: ["http://*/*", "https://*/*"], types: ["main_frame", "sub_frame"] },
      ["responseHeaders"],
    );
    browser.tabs.onRemoved.addListener((tabId) => this.tabs.delete(tabId));
  }

  /** The header the page at `url` in the tab came with: "" if it had none, undefined if it was not seen. */
  of(tabId: number, url: string): string | undefined {
    return this.tabs.get(tabId)?.get(pageOf(url));
  }
}

function pageOf(url: string): string {
  return url.split("#", 1)[0]!;
}

/** How long the tab's request may take to start. */
const REQUEST_START_MS = 10_000;

/** Adds `Referer: referrer` to the tab's next request, if that is for `to`. Call it right before the load. */
export function sendReferrer(tabId: number, to: string, referrer: string): void {
  const onSend = ({ url, requestHeaders = [] }: { url: string; requestHeaders?: browser.webRequest.HttpHeaders }) => {
    stop();
    // A move within the page requests nothing: the next request is then for some other page.
    if (pageOf(url) !== pageOf(to)) return {};
    return { requestHeaders: [...requestHeaders.filter((h) => h.name.toLowerCase() !== "referer"), { name: "Referer", value: referrer }] };
  };
  const timer = setTimeout(() => stop(), REQUEST_START_MS);
  function stop() {
    clearTimeout(timer);
    browser.webRequest.onBeforeSendHeaders.removeListener(onSend);
  }
  browser.webRequest.onBeforeSendHeaders.addListener(onSend, { urls: ["http://*/*", "https://*/*"], types: ["main_frame"], tabId }, ["blocking", "requestHeaders"]);
}
