/**
 * Network capture: the requests a tab made, as `tab.requests` returns them.
 * Capture of a tab starts the first time a Session asks for its requests.
 */
import type { TabParams } from "./methods.ts";
import { REDACTED } from "./redaction.ts";

/**
 * A request's kind, in the agent's words. Firefox reports fetch() and
 * XMLHttpRequest alike, so both are `fetch`.
 */
export const REQUEST_TYPES = [
  "document",
  "frame",
  "fetch",
  "script",
  "stylesheet",
  "image",
  "font",
  "media",
  "websocket",
  "ping",
  "object",
  "other",
] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];

/** Which requests `requests` lists. Every condition given must hold. */
export interface RequestFilter {
  /** Only requests that failed: a network error, or a status of 400 or more. */
  failed?: boolean;
  type?: RequestType;
  /** Only this method, any case. */
  method?: string;
  /** Only URLs that contain this text, any case. */
  url?: string;
}

/** The longest `--method` and `--url` filter text. */
export const MAX_REQUEST_FILTER_CHARS = 1_000;

/** A well-formed filter, as the extension checks one whatever the Daemon sends. */
export function isRequestFilter(value: unknown): value is RequestFilter {
  if (typeof value !== "object" || value === null) return false;
  const f = value as Record<string, unknown>;
  const text = (v: unknown) => v === undefined || (typeof v === "string" && v.length <= MAX_REQUEST_FILTER_CHARS);
  return (
    (f.failed === undefined || typeof f.failed === "boolean") &&
    (f.type === undefined || (REQUEST_TYPES as readonly unknown[]).includes(f.type)) &&
    text(f.method) &&
    text(f.url)
  );
}

export interface RequestsParams extends TabParams {
  /** One request, by the id the list shows; the list if left out. */
  id?: number;
  filter?: RequestFilter;
  /** With an id: include the response body, as far as it was kept. */
  body?: boolean;
}

/** An HTTP header. Cookie, Authorization and Set-Cookie values always read `[redacted]`. */
export interface RequestHeader {
  name: string;
  value: string;
}

/** What a redacted header's value reads. */
export const REDACTED_HEADER_VALUE = REDACTED;

/** One request as the list shows it. */
export interface RequestSummary {
  /** Its id in the tab, counted from 1 since capture started. */
  id: number;
  method: string;
  url: string;
  type: RequestType;
  /** pending: no answer yet; done: answered, maybe with an error status; failed: no answer, see `error`; redirected: see `redirectedTo`. */
  state: "pending" | "done" | "failed" | "redirected";
  /** The HTTP status, once the response headers arrived. */
  status?: number;
  /** Why it failed, as Firefox says, such as NS_ERROR_CONNECTION_REFUSED. */
  error?: string;
  redirectedTo?: string;
  /** Bytes received, once it is done. */
  size?: number;
  fromCache?: boolean;
}

/** One request in full. */
export interface RequestDetail extends RequestSummary {
  /** Such as `HTTP/1.1 404 Not Found`. */
  statusLine?: string;
  /** Once Firefox sent them. */
  requestHeaders?: RequestHeader[];
  /** Once they arrived. */
  responseHeaders?: RequestHeader[];
  /** The response body, only when asked for. */
  body?: ResponseBody;
}

/**
 * A response body, as the extension kept it while it streamed. Only text-like
 * bodies (JSON, HTML, text, JavaScript, XML) are kept, at most
 * MAX_BODY_BYTES of each; others are described.
 */
export type ResponseBody =
  | {
      kind: "text";
      /** The body's media type, such as `application/json`. */
      mimeType: string;
      text: string;
      /** The bytes kept: at most MAX_BODY_BYTES. */
      bytes: number;
      /** The body was longer than MAX_BODY_BYTES: only its start was kept. */
      truncated: boolean;
    }
  /** Not text: only its media type is told, if it had one. The request's `size` is its size. */
  | { kind: "binary"; mimeType?: string }
  /** The response had no body at all, such as a 204 or a HEAD. */
  | { kind: "empty" }
  | { kind: "none"; reason: BodyAbsence };

/**
 * Why a request has no body to show.
 * - pending: it is still arriving.
 * - redirected: the response was a redirect; its next hop is a request of its own.
 * - failed: no response came.
 * - let-go: the tab kept more than MAX_TAB_BODY_BYTES of bodies, so the oldest were let go.
 * - unreadable: Firefox did not let the extension read it, such as a response a service worker made.
 */
export type BodyAbsence = "pending" | "redirected" | "failed" | "let-go" | "unreadable";

/** The most bytes of one response body the extension keeps. */
export const MAX_BODY_BYTES = 20 * 1024;
/** The most bytes of response bodies the extension keeps for one tab: the oldest go first past it. */
export const MAX_TAB_BODY_BYTES = 2 * 1024 * 1024;

export type RequestsResult =
  | {
      kind: "list";
      /** This call started capture of the tab: requests made before it are not known. */
      started: boolean;
      /** The newest matching requests, oldest first, at most MAX_REQUESTS_LISTED. */
      requests: RequestSummary[];
      /** How many requests match, listed or not. */
      matched: number;
      /** How many of the page's requests the buffer let go, oldest first, to stay within its cap. */
      dropped: number;
      /** How many of the page's requests are not shown, as they were made in frames from Sites the agent may not read. */
      hidden: number;
    }
  | {
      kind: "request";
      started: boolean;
      /** Left out if the page has no request with that id. */
      request?: RequestDetail;
    };

/** The most requests one list returns. */
export const MAX_REQUESTS_LISTED = 100;
/** The most requests the extension keeps for one tab's page. */
export const MAX_REQUESTS_PER_TAB = 500;
