/**
 * Network capture: the requests each tab made, from `webRequest`.
 *
 * Capture of a tab starts the first time a Session asks for its requests, so
 * nothing is kept for tabs no agent looked at, and ends when the tab closes or
 * the Daemon's link drops. Each tab's log holds its current page's requests
 * only, at most MAX_REQUESTS_PER_TAB of them. Cookie and auth headers are
 * redacted as they arrive, so their values are never kept at all.
 *
 * Response bodies are read with `filterResponseData` while they stream: every
 * chunk is passed on to the page unchanged, and the start of a text-like body
 * (JSON, HTML, text, JavaScript, XML) is kept, at most MAX_BODY_BYTES of each
 * and MAX_TAB_BODY_BYTES of a tab's. Other bodies are described, not kept.
 *
 * `RequestLog` is the pure part, one per tab: it makes no WebExtension calls,
 * so it can be tested on its own.
 */
import {
  ErrorCodes,
  isRequestFilter,
  MAX_BODY_BYTES,
  MAX_REQUESTS_LISTED,
  MAX_REQUESTS_PER_TAB,
  MAX_TAB_BODY_BYTES,
  REDACTED_HEADER_VALUE,
  RpcError,
  type ResponseBody,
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
  /** Its body is being read as it streams. */
  watched?: boolean;
  /**
   * The body's bytes kept so far, as they came. They become text only when
   * an agent asks: a chunk may come before Firefox reports the headers that
   * say what it is.
   */
  chunks?: Uint8Array[];
  /** The body was longer than MAX_BODY_BYTES: only its start is kept. */
  truncated?: boolean;
  /**
   * Bytes of body that went through the filter, kept or not. Firefox reports
   * a size of 0 for a response a filter reads, so this is its size.
   */
  streamed?: number;
  /** Bytes of body it holds, toward MAX_TAB_BODY_BYTES. */
  bodyBytes: number;
  /** Why it has no body to show, or that it is binary or empty, once that is known. */
  bodyState?: ResponseBody;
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
  /** The entry each body being read belongs to: a redirect hands it to the next hop. */
  private readonly streaming = new Map<string, Entry>();
  private bodyBytes = 0;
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
      bodyBytes: 0,
    };
    this.entries.push(entry);
    this.live.set(start.requestId, entry);
    // A redirect's next hop: the body being read is its own.
    if (this.streaming.has(start.requestId)) this.watchBody(start.requestId);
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
    if (entry.chunks && !isTextLike(mimeTypeOf(entry))) this.binary(entry);
  }

  redirected(requestId: string, redirect: { statusCode: number; redirectUrl: string }): void {
    const entry = this.live.get(requestId);
    if (!entry) return;
    entry.state = "redirected";
    entry.status = redirect.statusCode;
    entry.redirectedTo = cut(redirect.redirectUrl, MAX_URL_CHARS);
    entry.bodyState = { kind: "none", reason: "redirected" };
    this.live.delete(requestId);
    this.resized(entry);
  }

  completed(requestId: string, done: ResponseHead & { size: number; fromCache: boolean }): void {
    const entry = this.live.get(requestId);
    if (!entry) return;
    // Response headers come with onHeadersReceived; a response from the cache may bring them only now.
    this.headersReceived(requestId, { ...done, headers: entry.responseHeaders ? undefined : done.headers });
    entry.state = "done";
    entry.size = Math.max(done.size, entry.streamed ?? 0);
    entry.fromCache = done.fromCache;
    this.live.delete(requestId);
  }

  failed(requestId: string, error: string): void {
    const entry = this.live.get(requestId);
    if (!entry) return;
    entry.state = "failed";
    entry.error = error;
    entry.bodyState = { kind: "none", reason: "failed" };
    if (this.streaming.get(requestId) === entry) this.streaming.delete(requestId);
    this.dropBody(entry);
    this.live.delete(requestId);
  }

  /** The request's body will be read as it streams. */
  watchBody(requestId: string): void {
    const entry = this.live.get(requestId);
    if (!entry) return;
    entry.watched = true;
    this.streaming.set(requestId, entry);
  }

  /**
   * A chunk of the request's body arrived. Its bytes are counted, and kept
   * while the body may be text and is within MAX_BODY_BYTES. Says whether to
   * go on reading: not for a request the log no longer has.
   */
  bodyData(requestId: string, data: Uint8Array): boolean {
    const entry = this.streaming.get(requestId);
    if (!entry) return false;
    entry.streamed = (entry.streamed ?? 0) + data.length;
    if (entry.bodyState || entry.truncated) return true;
    // Until the headers are in, it may be text.
    if (entry.responseHeaders !== undefined && !isTextLike(mimeTypeOf(entry))) {
      this.binary(entry);
      return true;
    }
    const room = MAX_BODY_BYTES - entry.bodyBytes;
    const kept = data.length > room ? data.subarray(0, room) : data;
    (entry.chunks ??= []).push(kept.slice());
    this.countBody(entry, kept.length);
    if (data.length > room) entry.truncated = true;
    return true;
  }

  /** The request's body ended. */
  bodyEnd(requestId: string): void {
    const entry = this.streaming.get(requestId);
    if (!entry) return;
    this.streaming.delete(requestId);
    if (!entry.chunks && !entry.bodyState) entry.bodyState = { kind: "empty" };
    // The body may end after Firefox called the request done.
    if (entry.state === "done") entry.size = Math.max(entry.size ?? 0, entry.streamed ?? 0);
  }

  /** Firefox would not let the body be read, or reading it failed. */
  bodyError(requestId: string): void {
    const entry = this.streaming.get(requestId);
    if (!entry) return;
    this.streaming.delete(requestId);
    this.dropBody(entry);
    entry.bodyState = { kind: "none", reason: "unreadable" };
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

  /** One request the agent may see, in full, with its body if asked. */
  get(id: number, visible: Visible, { body = false } = {}): RequestDetail | undefined {
    const entry = this.entries.find((e) => e.id === id && e.page === visible.site && e.frames.every(visible.frame));
    if (!entry) return undefined;
    const { requestId: _, page: __, frames: ___, chars: ____, watched: _____, chunks: ______, truncated: _______, bodyBytes: ________, bodyState: _________, ...detail } = entry;
    return structuredClone(body ? { ...detail, body: this.bodyOf(entry) } : detail);
  }

  private bodyOf(entry: Entry): ResponseBody {
    if (entry.bodyState) return entry.bodyState;
    // A cut body shows what was kept, though the rest still streams.
    if (this.streaming.get(entry.requestId) === entry && !entry.truncated) return { kind: "none", reason: "pending" };
    if (entry.chunks) {
      const mimeType = mimeTypeOf(entry);
      if (!isTextLike(mimeType)) return binaryBody(mimeType);
      let text = decode(entry.chunks, charsetOf(entry));
      // A character cut at the cap decodes as U+FFFD: it is not the page's.
      if (entry.truncated) text = text.replace(/\uFFFD$/, "");
      return { kind: "text", mimeType, text, bytes: entry.bodyBytes, truncated: entry.truncated === true };
    }
    if (entry.watched) return { kind: "none", reason: entry.state === "pending" ? "pending" : "unreadable" };
    // Images, fonts and media are never read: they are described.
    if (entry.state === "pending") return { kind: "none", reason: "pending" };
    const mimeType = mimeTypeOf(entry);
    return isTextLike(mimeType) ? { kind: "none", reason: "unreadable" } : binaryBody(mimeType);
  }

  /** The body is not text: it is described, and none of it is kept. */
  private binary(entry: Entry): void {
    const mimeType = mimeTypeOf(entry);
    this.dropBody(entry);
    entry.bodyState = binaryBody(mimeType);
  }

  /** Counts bytes of an entry's body, and lets the oldest bodies go while the tab keeps too many. */
  private countBody(entry: Entry, bytes: number): void {
    entry.bodyBytes += bytes;
    this.bodyBytes += bytes;
    for (const old of this.entries) {
      if (this.bodyBytes <= MAX_TAB_BODY_BYTES) break;
      if (old === entry || old.bodyBytes === 0) continue;
      this.dropBody(old);
      old.bodyState = { kind: "none", reason: "let-go" };
    }
  }

  private dropBody(entry: Entry): void {
    this.bodyBytes -= entry.bodyBytes;
    entry.bodyBytes = 0;
    entry.chunks = undefined;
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
      if (this.streaming.get(old.requestId) === old) this.streaming.delete(old.requestId);
      this.dropBody(old);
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

/** The response's Content-Type, without its parameters, lowercase. */
function mimeTypeOf(entry: Entry): string | undefined {
  const value = contentType(entry);
  const essence = value?.split(";", 1)[0]!.trim().toLowerCase();
  return essence ? essence : undefined;
}

function charsetOf(entry: Entry): string {
  return /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType(entry) ?? "")?.[1] ?? "utf-8";
}

function contentType(entry: Entry): string | undefined {
  return entry.responseHeaders?.find((h) => h.name.toLowerCase() === "content-type")?.value;
}

function binaryBody(mimeType: string | undefined): ResponseBody {
  return { kind: "binary", ...(mimeType !== undefined ? { mimeType } : {}) };
}

/** JSON, HTML, text, JavaScript and XML: the bodies worth keeping. A body with no type is not. */
export function isTextLike(mimeType: string | undefined): mimeType is string {
  return mimeType !== undefined && (mimeType.startsWith("text/") || /json|javascript|ecmascript|xml/.test(mimeType));
}

function decode(chunks: readonly Uint8Array[], charset: string): string {
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    decoder = new TextDecoder("utf-8");
  }
  return chunks.map((c, i) => decoder.decode(c, { stream: i < chunks.length - 1 })).join("");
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

/**
 * Requests whose bodies are never read: they are not text, or not HTTP
 * responses at all. A filter would make the page's media and images pass
 * through the extension for nothing.
 */
const UNREAD_TYPES = new Set<browser.webRequest.ResourceType>(["image", "imageset", "media", "font", "websocket"]);

/** Every tab's capture, fed by `webRequest` while at least one tab is captured. */
export class NetworkCapture {
  private readonly logs = new Map<number, RequestLog>();
  private readonly filter: browser.webRequest.RequestFilter = { urls: ["<all_urls>"] };
  /** Firefox's ids of the requests whose body a filter reads, and their tabs: a redirect's next hop keeps its filter. */
  private readonly filtering = new Map<string, number>();

  constructor() {
    browser.tabs.onRemoved.addListener((tabId) => {
      this.logs.delete(tabId);
      for (const [requestId, tab] of this.filtering) if (tab === tabId) this.filtering.delete(requestId);
      this.listen();
    });
  }

  /**
   * The tab's requests, or one of them, starting its capture if this is the
   * first ask. The caller has checked the Session may read the tab's page;
   * `mayReadFrame` says whether it may read a frame at a URL. Capture is the
   * tab's, not a Session's: every Session that may read the page sees it.
   */
  async requests({ id, filter, body }: RequestsParams, tab: browser.tabs.Tab, mayReadFrame: (url: string) => Promise<boolean>): Promise<RequestsResult> {
    if (id !== undefined && !(Number.isInteger(id) && id >= 1)) throw new RpcError(ErrorCodes.refused, "a request id is a whole number, 1 or more.");
    if (filter !== undefined && !isRequestFilter(filter)) throw new RpcError(ErrorCodes.refused, "malformed request filter.");
    if (body !== undefined && (typeof body !== "boolean" || id === undefined)) throw new RpcError(ErrorCodes.refused, "a body is asked for with a request id.");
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
      const request = log.get(id, visible, { body: body === true });
      return { kind: "request", started, ...(request ? { request } : {}) };
    }
    return { kind: "list", started, ...log.list(filter ?? {}, visible) };
  }

  /** Capture of every tab ends: no agent is left to ask. */
  stopAll(): void {
    this.logs.clear();
    this.filtering.clear();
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
    // Blocking, so a response's body can be read as it streams; the listener never blocks a request.
    events.onBeforeRequest.addListener(this.onBefore, this.filter, ["blocking"]);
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
    this.readBody(d.tabId, d.requestId, d.type);
  };

  /**
   * Reads the request's response body as it streams, if its tab is captured.
   * Every chunk goes on to the page unchanged, whatever the log keeps of it.
   */
  private readBody(tabId: number, requestId: string, type: browser.webRequest.ResourceType): void {
    const log = this.logOf(tabId);
    if (!log || UNREAD_TYPES.has(type) || this.filtering.has(requestId)) return;
    let stream: browser.webRequest.StreamFilter;
    try {
      stream = browser.webRequest.filterResponseData(requestId);
    } catch {
      return;
    }
    this.filtering.set(requestId, tabId);
    log.watchBody(requestId);
    const done = () => this.filtering.delete(requestId);
    stream.ondata = (event) => {
      // A copy: writing the chunk hands it on to the page.
      const chunk = new Uint8Array(event.data.slice(0));
      stream.write(event.data);
      // Once the log no longer has the request, the rest goes straight to the page.
      if (!this.logOf(tabId)?.bodyData(requestId, chunk)) {
        stream.disconnect();
        done();
      }
    };
    stream.onstop = () => {
      this.logOf(tabId)?.bodyEnd(requestId);
      stream.close();
      done();
    };
    stream.onerror = () => {
      this.logOf(tabId)?.bodyError(requestId);
      done();
    };
  }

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
