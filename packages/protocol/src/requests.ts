/**
 * Network capture: the requests a tab made, as `tab.requests` returns them.
 * Capture of a tab starts the first time a Session asks for its requests.
 */
import type { TabParams } from "./methods.ts";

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
}

/** An HTTP header. Cookie, Authorization and Set-Cookie values always read `[redacted]`. */
export interface RequestHeader {
  name: string;
  value: string;
}

/** What a redacted header's value reads. */
export const REDACTED_HEADER_VALUE = "[redacted]";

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
}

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
