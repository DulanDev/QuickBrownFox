/**
 * Network capture: the requests each tab made, from `webRequest`.
 *
 * Capture of a tab starts the first time a Session asks for its requests, so
 * nothing is kept for tabs no agent looked at, and ends when the tab closes or
 * the Daemon's link drops. Each tab's log holds its current page's requests
 * only, at most MAX_REQUESTS_PER_TAB of them. Cookie and auth headers are
 * redacted as they arrive, so their values are never kept at all.
 *
 * `RequestLog` is the pure part, one per tab: it makes no WebExtension calls,
 * so it can be tested on its own. A request's entry is the place to keep more
 * of it, such as its response body.
 */
import {
  ErrorCodes,
  isRequestFilter,
  MAX_REQUESTS_LISTED,
  MAX_REQUESTS_PER_TAB,
  REDACTED_HEADER_VALUE,
  RpcError,
  type RequestDetail,
  type RequestFilter,
  type RequestHeader,
  type RequestsParams,
  type RequestsResult,
  type RequestSummary,
  type RequestType,
} from "@quickbrownfox/protocol";
import { siteOf } from "./policy.ts";

/** Headers whose values are never kept: they carry the user's sessions and credentials. */
const REDACTED_HEADERS = new Set(["cookie", "cookie2", "set-cookie", "set-cookie2", "authorization", "proxy-authorization"]);
/** The longest URL an entry keeps, and the longest header value. */
export const MAX_URL_CHARS = 2_000;
export const MAX_HEADER_VALUE_CHARS = 2_000;
/** The most headers an entry keeps each way. */
export const MAX_HEADERS = 100;
/** The most characters of URLs and headers one tab's log keeps: the oldest requests go first past it. */
export const MAX_LOG_CHARS = 2_000_000;

/** Firefox's resource types, in the agent's words. */
const TYPE_NAMES: Partial<Record<browser.webRequest.ResourceType, RequestType>> = {
  main_frame: "document",
  sub_frame: "frame",
  xmlhttprequest: "fetch",
  json: "fetch",
  script: "script",
  stylesheet: "stylesheet",
  image: "image",
  imageset: "image",
  font: "font",
  media: "media",
  websocket: "websocket",
  ping: "ping",
  beacon: "ping",
  object: "object",
};

/** A request as Firefox starts it. */
export interface RequestStart {
  requestId: string;
  url: string;
  method: string;
  type: browser.webRequest.ResourceType;
  frameId: number;
  /** The document the request is for: the page itself, for a request of the top frame. */
  documentUrl: string | undefined;
  /** For a request in a frame, the frames it sits in, innermost first, the top one last, as Firefox gives them. */
  frameAncestors?: readonly { url: string }[] | undefined;
}

/** An HTTP response's head, as Firefox reports it. */
export interface ResponseHead {
  statusCode: number;
  statusLine?: string | undefined;
  headers?: readonly RequestHeader[] | undefined;
}

interface Entry extends RequestDetail {
  /** Firefox's id, which a redirect's next hop shares. */
  requestId: string;
  /** The Site of the page the request belongs to: only an agent that may read that Site sees it. */
  page: string | undefined;
  /**
   * For a request in a frame from another Site, the URL of each frame from
   * another Site it sits in, its own included: each needs its own Read consent (ADR 0006).
   */
  frames: string[];
  /** How many characters of URLs and headers it holds, toward MAX_LOG_CHARS. */
  chars: number;
}

/** Which of the page's requests the agent may see. */
export interface Visible {
  /** The Site of the page the agent may read. */
  site: string | undefined;
  /** Whether the agent may read a frame at this URL. */
  frame(url: string): boolean;
}

/** One tab's requests, since capture of it started, on its current page. */
export class RequestLog {
  private entries: Entry[] = [];
  /** The entry each live request of Firefox's is at now. */
  private readonly live = new Map<string, Entry>();
  private nextId = 1;
  private dropped = 0;
  private chars = 0;
  /** The Site of the page the tab is on, or is loading. */
  private page: string | undefined;
  /** Firefox's id for the latest document request of the top frame, which a redirect keeps… */
  private navigation: string | undefined;
  /** …and the id of its first entry: once its page commits, the requests before it go. */
  private navigationStart: number | undefined;

  constructor(
    pageUrl: string,
    private readonly max = MAX_REQUESTS_PER_TAB,
    private readonly maxChars = MAX_LOG_CHARS,
  ) {
    this.page = siteOf(pageUrl);
  }

  begin(start: RequestStart): void {
    if (start.type === "main_frame") {
      if (start.requestId !== this.navigation) {
        this.navigation = start.requestId;
        this.navigationStart = this.nextId;
      }
      this.page = siteOf(start.url);
    }
    const entry: Entry = {
      id: this.nextId++,
      requestId: start.requestId,
      ...pageAndFrames(start, this.page),
      method: start.method,
      url: cut(start.url, MAX_URL_CHARS),
      type: TYPE_NAMES[start.type] ?? "other",
      state: "pending",
      chars: 0,
    };
    this.entries.push(entry);
    this.live.set(start.requestId, entry);
    this.resized(entry);
  }

  /**
   * The tab's top frame committed a new page: the requests of the page
   * before go. A document request that never commits, such as a download or
   * a 204, leaves the log as it was.
   */
  committed(): void {
    if (this.navigationStart === undefined) return;
    const start = this.navigationStart;
    this.navigationStart = undefined;
    const gone = this.entries.filter((e) => e.id < start);
    this.entries = this.entries.filter((e) => e.id >= start);
    this.forget(gone);
    this.dropped = 0;
  }

  sent(requestId: string, headers: readonly RequestHeader[] | undefined): void {
    const entry = this.live.get(requestId);
    if (!entry || !headers) return;
    entry.requestHeaders = kept(headers);
    this.resized(entry);
  }

  headersReceived(requestId: string, response: ResponseHead): void {
    const entry = this.live.get(requestId);
    if (!entry) return;
    entry.status = response.statusCode;
    if (response.statusLine) entry.statusLine = response.statusLine;
    if (response.headers) entry.responseHeaders = kept(response.headers);
    this.resized(entry);
  }

  redirected(requestId: string, redirect: { statusCode: number; redirectUrl: string }): void {
    const entry = this.live.get(requestId);
    if (!entry) return;
    entry.state = "redirected";
    entry.status = redirect.statusCode;
    entry.redirectedTo = cut(redirect.redirectUrl, MAX_URL_CHARS);
    this.live.delete(requestId);
    this.resized(entry);
  }

  completed(requestId: string, done: ResponseHead & { size: number; fromCache: boolean }): void {
    const entry = this.live.get(requestId);
    if (!entry) return;
    // Response headers come with onHeadersReceived; a response from the cache may bring them only now.
    this.headersReceived(requestId, { ...done, headers: entry.responseHeaders ? undefined : done.headers });
    entry.state = "done";
    entry.size = done.size;
    entry.fromCache = done.fromCache;
    this.live.delete(requestId);
  }

  failed(requestId: string, error: string): void {
    const entry = this.live.get(requestId);
    if (!entry) return;
    entry.state = "failed";
    entry.error = error;
    this.live.delete(requestId);
  }

  /** Each frame URL the page's requests on `site` need consent for. */
  frameUrls(site: string | undefined): string[] {
    return [...new Set(this.entries.filter((e) => e.page === site).flatMap((e) => e.frames))];
  }

  /**
   * The newest requests the agent may see that match, at most
   * MAX_REQUESTS_LISTED, oldest first; and how many it may not see, as they
   * were made in frames from Sites it may not read.
   */
  list(filter: RequestFilter, visible: Visible): { requests: RequestSummary[]; matched: number; dropped: number; hidden: number } {
    const onPage = this.entries.filter((e) => e.page === visible.site);
    const seen = onPage.filter((e) => e.frames.every(visible.frame));
    const matching = seen.filter((e) => matches(e, filter));
    return {
      requests: matching.slice(-MAX_REQUESTS_LISTED).map(summary),
      matched: matching.length,
      dropped: this.dropped,
      hidden: onPage.length - seen.length,
    };
  }

  /** One request the agent may see, in full. */
  get(id: number, visible: Visible): RequestDetail | undefined {
    const entry = this.entries.find((e) => e.id === id && e.page === visible.site && e.frames.every(visible.frame));
    if (!entry) return undefined;
    const { requestId: _, page: __, frames: ___, chars: ____, ...detail } = entry;
    return structuredClone(detail);
  }

  /** Counts the entry's new size, and lets the oldest requests go while the log is over either cap. */
  private resized(entry: Entry): void {
    const chars = entry.url.length + (entry.redirectedTo?.length ?? 0) + headerChars(entry.requestHeaders) + headerChars(entry.responseHeaders);
    this.chars += chars - entry.chars;
    entry.chars = chars;
    let over = 0;
    let freed = 0;
    while (
      over < this.entries.length - 1 &&
      (this.entries.length - over > this.max || this.chars - freed > this.maxChars)
    ) {
      freed += this.entries[over]!.chars;
      over++;
    }
    if (over === 0) return;
    const gone = this.entries.splice(0, over);
    this.dropped += gone.length;
    this.forget(gone);
  }

  private forget(gone: readonly Entry[]): void {
    for (const old of gone) {
      this.chars -= old.chars;
      if (this.live.get(old.requestId) === old) this.live.delete(old.requestId);
    }
  }
}

/**
 * The Site of the page a request belongs to, and the frames from other Sites
 * it was made in. A top-frame request names its page, so a late one from the
 * page before is still that page's; a frame's request names the top frame
 * among its ancestors.
 */
function pageAndFrames(start: RequestStart, current: string | undefined): { page: string | undefined; frames: string[] } {
  if (start.type === "main_frame") return { page: current, frames: [] };
  const ancestors = (start.frameAncestors ?? []).map((a) => a.url);
  if (start.frameId === 0) return { page: start.documentUrl !== undefined ? siteOf(start.documentUrl) : current, frames: [] };
  // A frame's own document request is for the frame at its URL; any other request is for its document.
  const own = start.type === "sub_frame" ? start.url : start.documentUrl;
  const chain = [...(own !== undefined ? [own] : []), ...ancestors];
  const top = ancestors.length > 0 ? ancestors.at(-1)! : undefined;
  const page = top !== undefined ? siteOf(top) : current;
  // The top frame is the page; same-Site frames are covered by its consent.
  const frames = chain.slice(0, top !== undefined ? -1 : undefined).filter((url) => siteOf(url) !== page);
  // A frame whose URL is unknown is never shown under the page's consent.
  return { page, frames: own === undefined ? ["about:unknown"] : frames };
}

function headerChars(headers: readonly RequestHeader[] | undefined): number {
  return headers?.reduce((sum, h) => sum + h.name.length + h.value.length, 0) ?? 0;
}

function matches(entry: Entry, filter: RequestFilter): boolean {
  if (filter.failed && !(entry.state === "failed" || (entry.status !== undefined && entry.status >= 400))) return false;
  if (filter.type !== undefined && entry.type !== filter.type) return false;
  if (filter.method !== undefined && entry.method.toUpperCase() !== filter.method.toUpperCase()) return false;
  if (filter.url !== undefined && !entry.url.toLowerCase().includes(filter.url.toLowerCase())) return false;
  return true;
}

function summary(entry: Entry): RequestSummary {
  const { id, method, url, type, state, status, error, redirectedTo, size, fromCache } = entry;
  return {
    id,
    method,
    url,
    type,
    state,
    ...(status !== undefined ? { status } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(redirectedTo !== undefined ? { redirectedTo } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(fromCache !== undefined ? { fromCache } : {}),
  };
}

/** Headers as an entry keeps them: redacted, cut, at most MAX_HEADERS. */
function kept(headers: readonly RequestHeader[]): RequestHeader[] {
  return headers.slice(0, MAX_HEADERS).map(({ name, value }) => ({
    name,
    value: REDACTED_HEADERS.has(name.toLowerCase()) ? REDACTED_HEADER_VALUE : cut(value, MAX_HEADER_VALUE_CHARS),
  }));
}

/** Text cut to at most `max` characters, with an ellipsis, never between the halves of a surrogate pair. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end--;
  return `${text.slice(0, end)}…`;
}

/** Firefox's headers, with binary values read as text. */
function headersOf(headers: browser.webRequest.HttpHeaders | undefined): RequestHeader[] | undefined {
  return headers?.map(({ name, value, binaryValue }) => ({
    name,
    value: value ?? (binaryValue ? String.fromCharCode(...binaryValue.slice(0, MAX_HEADER_VALUE_CHARS + 1)) : ""),
  }));
}

/** Every tab's capture, fed by `webRequest` while at least one tab is captured. */
export class NetworkCapture {
  private readonly logs = new Map<number, RequestLog>();
  private readonly filter: browser.webRequest.RequestFilter = { urls: ["<all_urls>"] };

  constructor() {
    browser.tabs.onRemoved.addListener((tabId) => {
      this.logs.delete(tabId);
      this.listen();
    });
  }

  /**
   * The tab's requests, or one of them, starting its capture if this is the
   * first ask. The caller has checked the Session may read the tab's page;
   * `mayReadFrame` says whether it may read a frame at a URL. Capture is the
   * tab's, not a Session's: every Session that may read the page sees it.
   */
  async requests({ id, filter }: RequestsParams, tab: browser.tabs.Tab, mayReadFrame: (url: string) => Promise<boolean>): Promise<RequestsResult> {
    if (id !== undefined && !(Number.isInteger(id) && id >= 1)) throw new RpcError(ErrorCodes.refused, "a request id is a whole number, 1 or more.");
    if (filter !== undefined && !isRequestFilter(filter)) throw new RpcError(ErrorCodes.refused, "malformed request filter.");
    const tabId = tab.id!;
    let log = this.logs.get(tabId);
    const started = log === undefined;
    if (!log) {
      log = new RequestLog(tab.url ?? "");
      this.logs.set(tabId, log);
      this.listen();
    }
    const site = siteOf(tab.url ?? "");
    const readable = new Set<string>();
    for (const url of log.frameUrls(site)) if (siteOf(url) !== undefined && (await mayReadFrame(url))) readable.add(url);
    const visible = { site, frame: (url: string) => readable.has(url) };
    if (id !== undefined) {
      const request = log.get(id, visible);
      return { kind: "request", started, ...(request ? { request } : {}) };
    }
    return { kind: "list", started, ...log.list(filter ?? {}, visible) };
  }

  /** Capture of every tab ends: no agent is left to ask. */
  stopAll(): void {
    this.logs.clear();
    this.listen();
  }

  private logOf(tabId: number): RequestLog | undefined {
    return tabId < 0 ? undefined : this.logs.get(tabId);
  }

  /** Listens while some tab is captured, and not otherwise. */
  private listen(): void {
    const on = this.logs.size > 0;
    const events = browser.webRequest;
    if (on === events.onBeforeRequest.hasListener(this.onBefore)) return;
    if (!on) {
      events.onBeforeRequest.removeListener(this.onBefore);
      events.onSendHeaders.removeListener(this.onSend);
      events.onHeadersReceived.removeListener(this.onHeaders);
      events.onBeforeRedirect.removeListener(this.onRedirect);
      events.onCompleted.removeListener(this.onCompleted);
      events.onErrorOccurred.removeListener(this.onError);
      browser.webNavigation.onCommitted.removeListener(this.onCommitted);
      return;
    }
    events.onBeforeRequest.addListener(this.onBefore, this.filter);
    events.onSendHeaders.addListener(this.onSend, this.filter, ["requestHeaders"]);
    events.onHeadersReceived.addListener(this.onHeaders, this.filter, ["responseHeaders"]);
    events.onBeforeRedirect.addListener(this.onRedirect, this.filter);
    events.onCompleted.addListener(this.onCompleted, this.filter, ["responseHeaders"]);
    events.onErrorOccurred.addListener(this.onError, this.filter);
    browser.webNavigation.onCommitted.addListener(this.onCommitted);
  }

  private readonly onBefore = (d: browser.webRequest._OnBeforeRequestDetails) => {
    // Firefox gives each frame's ancestors, though the typings leave them out.
    const { frameAncestors } = d as { frameAncestors?: { url: string }[] };
    this.logOf(d.tabId)?.begin({
      requestId: d.requestId,
      url: d.url,
      method: d.method,
      type: d.type,
      frameId: d.frameId,
      documentUrl: d.documentUrl,
      frameAncestors,
    });
  };
  private readonly onSend = (d: browser.webRequest._OnSendHeadersDetails) => {
    this.logOf(d.tabId)?.sent(d.requestId, headersOf(d.requestHeaders));
  };
  private readonly onHeaders = (d: browser.webRequest._OnHeadersReceivedDetails) => {
    this.logOf(d.tabId)?.headersReceived(d.requestId, { statusCode: d.statusCode, statusLine: d.statusLine, headers: headersOf(d.responseHeaders) });
  };
  private readonly onRedirect = (d: browser.webRequest._OnBeforeRedirectDetails) => {
    this.logOf(d.tabId)?.redirected(d.requestId, { statusCode: d.statusCode, redirectUrl: d.redirectUrl });
  };
  private readonly onCompleted = (d: browser.webRequest._OnCompletedDetails) => {
    this.logOf(d.tabId)?.completed(d.requestId, {
      statusCode: d.statusCode,
      statusLine: d.statusLine,
      size: d.responseSize,
      fromCache: d.fromCache,
      headers: headersOf(d.responseHeaders),
    });
  };
  private readonly onCommitted = (d: browser.webNavigation._OnCommittedDetails) => {
    if (d.frameId === 0) this.logOf(d.tabId)?.committed();
  };
  private readonly onError = (d: browser.webRequest._OnErrorOccurredDetails) => {
    this.logOf(d.tabId)?.failed(d.requestId, d.error);
  };
}
