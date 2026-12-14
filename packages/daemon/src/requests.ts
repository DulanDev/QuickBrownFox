/**
 * `requests`: the requests the current tab made since capture of it started,
 * or one of them in full, with its response body if asked. The extension
 * captures, redacts, filters and keeps bodies; this checks the command line
 * and writes the output.
 */
import {
  ExtensionMethods,
  MAX_BODY_BYTES,
  MAX_REQUEST_FILTER_CHARS,
  MAX_REQUESTS_LISTED,
  MAX_REQUESTS_PER_TAB,
  MAX_TAB_BODY_BYTES,
  REQUEST_TYPES,
  type RequestDetail,
  type RequestFilter,
  type RequestsResult,
  type RequestSummary,
  type RequestType,
  type ResponseBody,
} from "@quickbrownfox/protocol";
import { callTab, type CommandSpec } from "./commands.ts";
import { ParseError } from "./parse.ts";

/** The `--type` values: Firefox's types, and `xhr`, which is `fetch`. */
const TYPE_WORDS = REQUEST_TYPES.flatMap((t) => (t === "fetch" ? ["fetch", "xhr"] : [t]));
/** The longest URL a list line shows. */
const MAX_LISTED_URL_CHARS = 200;

const FILTER_FLAGS = ["failed", "type", "method", "url"] as const;

export const requests: CommandSpec = {
  name: "requests",
  summary: "List the requests the current tab made, or show one with its headers.",
  details:
    "requests        the page's requests, oldest first, one per line: id, method, status, type, size, URL.\n" +
    "                The status is a number, pending, failed (with Firefox's reason) or a redirect (→ where).\n" +
    `                At most the newest ${MAX_REQUESTS_LISTED} that match are shown.\n` +
    "requests <id>   one request in full: its status line, size, and request and response headers.\n" +
    "requests <id> --body   the same, and its response body after them.\n\n" +
    "Capture of a tab starts the first time a Session asks for its requests: requests made before that\n" +
    "are not known, and the first call says capture has just started. Run the step that makes the\n" +
    "requests, then `requests` again. The list holds the current page's requests only: loading another\n" +
    `page starts it afresh, and it keeps the page's newest ${MAX_REQUESTS_PER_TAB}. Capture ends when the tab closes.\n` +
    "Firefox reports fetch() and XMLHttpRequest alike: both are type fetch, and --type xhr means fetch.\n" +
    "Capture is the tab's: every Session that may read the page sees the same requests.\n" +
    "Cookie, Authorization and Set-Cookie header values are always redacted.\n" +
    "Response bodies are read as they arrive, and the page gets them unchanged. Only text-like bodies are\n" +
    `kept (JSON, HTML, text, JavaScript, XML), at most the first ${formatSize(MAX_BODY_BYTES)} of each, and the newest\n` +
    `${formatSize(MAX_TAB_BODY_BYTES)} of a tab's: any other body is described by its type and size. Requests made\n` +
    "before capture started have no body.\n" +
    "Needs the user's Read consent for the page's Site, and works on the user's own tabs too. Requests\n" +
    "made in a frame from another Site show only under that Site's own Read consent; the rest are counted.",
  args: [{ name: "id" }],
  flags: [
    { name: "failed", summary: "only requests that failed, or got a status of 400 or more" },
    { name: "type", value: "<type>", summary: `only one type: ${TYPE_WORDS.join(", ")}` },
    { name: "method", value: "<method>", summary: "only one method, such as POST" },
    { name: "url", value: "<text>", summary: "only URLs that contain the text, any case" },
    { name: "body", summary: "with an id: show the response body too" },
  ],
  check({ args: [id], flags }) {
    if (id === undefined && flags.body !== undefined) {
      throw new ParseError("requests --body: give a request id, as in `requests 3 --body`. Run `requests` for the ids.");
    }
    if (id !== undefined) {
      if (!/^[1-9]\d{0,14}$/.test(id)) throw new ParseError(`requests: "${id}" is not a request id. Run \`requests\` for the ids.`);
      if (FILTER_FLAGS.some((f) => flags[f] !== undefined)) throw new ParseError("requests <id>: takes no filters. Run `help requests` for usage.");
    }
    if (flags.type !== undefined && !TYPE_WORDS.includes(String(flags.type))) {
      throw new ParseError(`requests: unknown --type "${flags.type}", expected one of: ${TYPE_WORDS.join(", ")}.`);
    }
    for (const name of ["method", "url"] as const) {
      const value = flags[name];
      if (typeof value === "string" && (value === "" || value.length > MAX_REQUEST_FILTER_CHARS)) {
        throw new ParseError(`requests: --${name} takes some text, at most ${MAX_REQUEST_FILTER_CHARS.toLocaleString("en-US")} characters.`);
      }
    }
  },
  async run({ engine }, { args: [id], flags }) {
    const tabId = engine.session.requireTab();
    if (id !== undefined) {
      const body = flags.body !== undefined;
      const result = await callTab<RequestsResult>(engine, ExtensionMethods.requests, { tabId, id: Number(id), ...(body ? { body: true } : {}) });
      if (result.kind !== "request" || !result.request) {
        throw new Error(
          result.started
            ? `capture of this tab's requests started just now, so it has no request ${id} yet.` +
                (body ? " Bodies are kept only for requests made after capture started: run the step that makes the request again." : "") +
                " Run `requests` after the page makes some."
            : `this page has no request ${id}. Run \`requests\` for the ids: loading another page starts the list afresh.` +
                (body ? " Requests made before capture started are not listed, and have no body." : ""),
        );
      }
      const lines = [describeRequest(result.request)];
      if (result.request.body) lines.push(...describeBody(result.request.body, result.request));
      return lines.join("\n");
    }
    const filter = filterOf(flags);
    const result = await callTab<RequestsResult>(engine, ExtensionMethods.requests, {
      tabId,
      ...(Object.keys(filter).length > 0 ? { filter } : {}),
    });
    if (result.kind !== "list") throw new Error("the extension did not answer with a list.");
    return describeList(result, Object.keys(filter).length > 0);
  },
};

function filterOf(flags: Record<string, string | true>): RequestFilter {
  const filter: RequestFilter = {};
  if (flags.failed !== undefined) filter.failed = true;
  if (typeof flags.type === "string") filter.type = (flags.type === "xhr" ? "fetch" : flags.type) as RequestType;
  if (typeof flags.method === "string") filter.method = flags.method;
  if (typeof flags.url === "string") filter.url = flags.url;
  return filter;
}

function describeList(result: Extract<RequestsResult, { kind: "list" }>, filtered: boolean): string {
  if (result.started) {
    return (
      "Capture of this tab's requests started just now: requests made before it are not known. " +
      "Run `requests` again once the page has made some."
    );
  }
  const hidden =
    result.hidden > 0
      ? [
          `[${count(result.hidden)} requests made in frames from other Sites not shown: they need those Sites' own Read consent]`,
        ]
      : [];
  if (result.requests.length === 0) return [filtered ? "no matching requests" : "no requests yet on this page", ...hidden].join("\n");
  const lines = result.requests.map(describeLine);
  if (result.matched > result.requests.length) {
    lines.push(
      `[${count(result.matched)} matching requests: only the newest ${count(result.requests.length)} shown. ` +
        "Use --type, --failed, --method or --url to see fewer]",
    );
  }
  if (result.dropped > 0) {
    lines.push(
      `[${count(result.dropped)} older requests of this page were let go: at most the newest ${count(MAX_REQUESTS_PER_TAB)} are kept]`,
    );
  }
  return [...lines, ...hidden].join("\n");
}

/** One list line: `3 GET 200 fetch 1.5 kB http://…`. */
function describeLine(r: RequestSummary): string {
  const url = ellipsize(r.url, MAX_LISTED_URL_CHARS);
  switch (r.state) {
    case "pending":
      return `${r.id} ${r.method} pending ${r.type} ${url}`;
    case "failed":
      return `${r.id} ${r.method} failed ${r.type} ${url} (${r.error ?? "unknown error"})`;
    case "redirected":
      return `${r.id} ${r.method} ${r.status ?? "?"} ${r.type} ${url} → ${ellipsize(r.redirectedTo ?? "?", MAX_LISTED_URL_CHARS)}`;
    case "done":
      return `${r.id} ${r.method} ${r.status ?? "?"} ${r.type} ${r.fromCache ? "(cache)" : r.size !== undefined ? formatSize(r.size) : "?"} ${url}`;
  }
}

function describeRequest(r: RequestDetail): string {
  const status = r.statusLine ?? (r.status !== undefined ? String(r.status) : undefined);
  const lines = [`request ${r.id}: ${r.method} ${r.url}`, `type: ${r.type}`];
  switch (r.state) {
    case "pending":
      lines.push(`status: pending${status ? ` (headers in: ${status})` : ""}`);
      break;
    case "failed":
      lines.push(`status: failed (${r.error ?? "unknown error"})`);
      break;
    case "redirected":
      lines.push(`status: ${status ?? "?"}, redirected to ${r.redirectedTo ?? "?"}`);
      break;
    case "done":
      lines.push(`status: ${status ?? "?"}`);
  }
  if (r.size !== undefined) lines.push(`size: ${formatSize(r.size)}${r.fromCache ? " (from cache)" : ""}`);
  for (const [label, headers] of [
    ["request headers", r.requestHeaders],
    ["response headers", r.responseHeaders],
  ] as const) {
    if (headers === undefined) continue;
    lines.push(`${label}:`, ...headers.map((h) => `  ${h.name}: ${h.value}`));
  }
  return lines.join("\n");
}

function describeBody(body: ResponseBody, r: RequestDetail): string[] {
  switch (body.kind) {
    case "text": {
      if (!body.truncated) return [`body (${body.mimeType}, ${formatSize(body.bytes)}):`, body.text];
      const of = r.size !== undefined && r.size > body.bytes ? ` of ${formatSize(r.size)}` : "";
      return [
        `body (${body.mimeType}, cut: only the first ${formatSize(body.bytes)}${of} were kept):`,
        body.text,
        `[body cut at ${formatSize(body.bytes)}: QuickBrownFox keeps at most ${formatSize(MAX_BODY_BYTES)} of a response body]`,
      ];
    }
    case "binary": {
      const size = r.size !== undefined ? `, ${formatSize(r.size)}` : "";
      return [body.mimeType !== undefined ? `body: ${body.mimeType}${size}, not text, so not shown` : `body: no Content-Type${size}, so not shown`];
    }
    case "empty":
      return ["body: empty"];
    case "none":
      switch (body.reason) {
        case "pending":
          return [`body: still arriving. Run \`requests ${r.id} --body\` again once the request is done.`];
        case "redirected":
          return ["body: none, the response was a redirect. The next hop is a request of its own."];
        case "failed":
          return ["body: none, the request failed."];
        case "let-go":
          return [`body: let go, this tab keeps at most ${formatSize(MAX_TAB_BODY_BYTES)} of response bodies, the newest.`];
        case "unreadable":
          return ["body: not readable, Firefox did not let QuickBrownFox read it as it arrived."];
      }
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Text cut to at most `max` characters, with an ellipsis, never between the halves of a surrogate pair. */
function ellipsize(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end--;
  return `${text.slice(0, end)}…`;
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}
