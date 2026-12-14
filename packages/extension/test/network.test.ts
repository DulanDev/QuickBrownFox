import { describe, expect, it } from "vitest";
import { MAX_BODY_BYTES, MAX_TAB_BODY_BYTES } from "@quickbrownfox/protocol";
import { cut, RequestLog, type Visible } from "../src/network.ts";

const PAGE = "https://shop.example/cart";

/** What an agent with Read consent for `site`, and for frames on `frameSites`, may see. */
const on = (site: string, frameSites: string[] = []): Visible => ({ site, frame: (url) => frameSites.some((s) => new URL(url).hostname.endsWith(s)) });

/** A log for a tab on PAGE, and a counter for Firefox's request ids. */
function log(max?: number) {
  const requests = new RequestLog(PAGE, max);
  let next = 0;
  const begin = (url: string, more: { method?: string; type?: browser.webRequest.ResourceType; frameId?: number; documentUrl?: string; frameAncestors?: { url: string }[] } = {}) => {
    const requestId = String(++next);
    requests.begin({ requestId, url, method: more.method ?? "GET", type: more.type ?? "xmlhttprequest", frameId: more.frameId ?? 0, documentUrl: more.documentUrl ?? PAGE, frameAncestors: more.frameAncestors });
    return requestId;
  };
  return { requests, begin };
}

describe("RequestLog", () => {
  it("lists a fetch with its method, URL, type, status and size once it completes", () => {
    const { requests, begin } = log();
    const id = begin("https://shop.example/api/cart", { method: "POST" });
    requests.completed(id, { statusCode: 201, statusLine: "HTTP/1.1 201 Created", size: 512, fromCache: false });

    expect(requests.list({}, on("shop.example"))).toEqual({
      requests: [{ id: 1, method: "POST", url: "https://shop.example/api/cart", type: "fetch", state: "done", status: 201, size: 512, fromCache: false }],
      matched: 1,
      dropped: 0,
      hidden: 0,
    });
  });

  it("shows a request still waiting for its answer as pending, and one that failed with Firefox's error", () => {
    const { requests, begin } = log();
    begin("https://shop.example/slow");
    const failed = begin("https://down.example/x.js", { type: "script" });
    requests.failed(failed, "NS_ERROR_CONNECTION_REFUSED");

    expect(requests.list({}, on("shop.example")).requests).toEqual([
      { id: 1, method: "GET", url: "https://shop.example/slow", type: "fetch", state: "pending" },
      { id: 2, method: "GET", url: "https://down.example/x.js", type: "script", state: "failed", error: "NS_ERROR_CONNECTION_REFUSED" },
    ]);
  });

  it("always redacts cookie, Authorization and Set-Cookie headers, whatever their case", () => {
    const { requests, begin } = log();
    const id = begin("https://shop.example/api/me");
    requests.sent(id, [
      { name: "Accept", value: "application/json" },
      { name: "Cookie", value: "sid=s3cret" },
      { name: "authorization", value: "Bearer t0ken" },
      { name: "Proxy-Authorization", value: "Basic abc" },
    ]);
    requests.headersReceived(id, { statusCode: 200, statusLine: "HTTP/1.1 200 OK", headers: [
      { name: "Content-Type", value: "application/json" },
      { name: "set-cookie", value: "sid=n3w; HttpOnly" },
    ] });

    const detail = requests.get(1, on("shop.example"));
    expect(detail?.requestHeaders).toEqual([
      { name: "Accept", value: "application/json" },
      { name: "Cookie", value: "[redacted]" },
      { name: "authorization", value: "[redacted]" },
      { name: "Proxy-Authorization", value: "[redacted]" },
    ]);
    expect(detail?.responseHeaders).toEqual([
      { name: "Content-Type", value: "application/json" },
      { name: "set-cookie", value: "[redacted]" },
    ]);
    expect(detail).toMatchObject({ status: 200, statusLine: "HTTP/1.1 200 OK", state: "pending" });
    expect(JSON.stringify(requests.list({}, on("shop.example")))).not.toMatch(/s3cret|t0ken|n3w/);
  });

  it("filters by failure, type, method and URL text", () => {
    const { requests, begin } = log();
    const ok = begin("https://shop.example/api/a");
    requests.completed(ok, { statusCode: 200, size: 1, fromCache: false });
    const missing = begin("https://shop.example/api/B", { method: "post" });
    requests.completed(missing, { statusCode: 404, size: 1, fromCache: false });
    const script = begin("https://cdn.example/app.js", { type: "script" });
    requests.failed(script, "NS_ERROR_UNKNOWN_HOST");

    const ids = (filter: Parameters<RequestLog["list"]>[0]) => requests.list(filter, on("shop.example")).requests.map((r) => r.id);
    expect(ids({ failed: true })).toEqual([2, 3]);
    expect(ids({ type: "fetch" })).toEqual([1, 2]);
    expect(ids({ method: "POST" })).toEqual([2]);
    expect(ids({ url: "API/b" })).toEqual([2]);
    expect(ids({ failed: true, type: "script" })).toEqual([3]);
    expect(requests.list({ failed: true }, on("shop.example")).matched).toBe(2);
  });

  it("follows a redirect as one request redirected, then the next hop as a new one", () => {
    const { requests, begin } = log();
    const id = begin("https://shop.example/old");
    requests.redirected(id, { statusCode: 301, redirectUrl: "https://shop.example/new" });
    requests.begin({ requestId: id, url: "https://shop.example/new", method: "GET", type: "xmlhttprequest", frameId: 0, documentUrl: PAGE });
    requests.completed(id, { statusCode: 200, size: 3, fromCache: false });

    expect(requests.list({}, on("shop.example")).requests).toMatchObject([
      { id: 1, state: "redirected", status: 301, redirectedTo: "https://shop.example/new" },
      { id: 2, state: "done", status: 200 },
    ]);
  });

  it("keeps only the newest requests within its cap, and counts those it let go", () => {
    const { requests, begin } = log(3);
    for (let i = 1; i <= 5; i++) begin(`https://shop.example/${i}`);

    const listed = requests.list({}, on("shop.example"));
    expect(listed.requests.map((r) => r.id)).toEqual([3, 4, 5]);
    expect(listed.dropped).toBe(2);
    expect(requests.get(1, on("shop.example"))).toBeUndefined();
  });

  it("lists at most the newest MAX_REQUESTS_LISTED matches, and says how many matched", () => {
    const { requests, begin } = log(500);
    for (let i = 1; i <= 150; i++) begin(`https://shop.example/${i}`);

    const listed = requests.list({}, on("shop.example"));
    expect(listed.requests).toHaveLength(100);
    expect(listed.requests[0]!.id).toBe(51);
    expect(listed.matched).toBe(150);
  });

  it("starts afresh once the tab commits a new page, keeping the ids counting", () => {
    const { requests, begin } = log();
    begin("https://shop.example/api/a");
    const nav = begin("https://shop.example/next", { type: "main_frame" });
    // The page's document request redirects: it stays the same navigation.
    requests.redirected(nav, { statusCode: 302, redirectUrl: "https://shop.example/next/" });
    requests.begin({ requestId: nav, url: "https://shop.example/next/", method: "GET", type: "main_frame", frameId: 0, documentUrl: undefined });
    expect(requests.list({}, on("shop.example")).requests.map((r) => r.id)).toEqual([1, 2, 3]);

    requests.committed();
    begin("https://shop.example/next/app.js", { type: "script", documentUrl: "https://shop.example/next/" });

    expect(requests.list({}, on("shop.example")).requests.map((r) => [r.id, r.type])).toEqual([
      [2, "document"],
      [3, "document"],
      [4, "script"],
    ]);
  });

  it("keeps the page's requests when a document request never commits, such as a download", () => {
    const { requests, begin } = log();
    begin("https://shop.example/api/a");
    const download = begin("https://shop.example/report.pdf", { type: "main_frame" });
    requests.completed(download, { statusCode: 200, size: 10, fromCache: false });

    expect(requests.list({}, on("shop.example")).requests.map((r) => r.id)).toEqual([1, 2]);
  });

  it("shows only the requests of the page on the Site the agent may read", () => {
    const { requests, begin } = log();
    begin("https://shop.example/api/a");
    // The user goes on to a Site without consent: its requests never show under shop.example's.
    begin("https://bank.example/", { type: "main_frame", documentUrl: undefined });
    requests.committed();
    begin("https://bank.example/api/balance", { documentUrl: "https://bank.example/" });

    expect(requests.list({}, on("shop.example")).requests).toEqual([]);
    expect(requests.get(3, on("shop.example"))).toBeUndefined();
    expect(requests.list({}, on("bank.example")).requests.map((r) => r.id)).toEqual([2, 3]);
  });

  it("cuts very long URLs and header values, and keeps at most 100 headers", () => {
    const { requests, begin } = log();
    const id = begin(`https://shop.example/?q=${"x".repeat(5_000)}`);
    requests.sent(id, Array.from({ length: 150 }, (_, i) => ({ name: `X-${i}`, value: "v".repeat(5_000) })));

    const detail = requests.get(1, on("shop.example"))!;
    expect(detail.url.length).toBeLessThanOrEqual(2_000);
    expect(detail.url.endsWith("…")).toBe(true);
    expect(detail.requestHeaders).toHaveLength(100);
    expect(detail.requestHeaders![0]!.value.length).toBeLessThanOrEqual(2_000);
  });

  it("shows a request made in a frame from another Site only under that Site's own consent, and counts the rest", () => {
    const { requests, begin } = log();
    const top = [{ url: PAGE }];
    begin("https://pay.example/widget", { type: "sub_frame", frameId: 5, frameAncestors: top });
    begin("https://pay.example/api/card", { frameId: 5, documentUrl: "https://pay.example/widget", frameAncestors: top });
    // A frame from the page's own Site is covered by the page's consent.
    begin("https://shop.example/api/frame", { frameId: 6, documentUrl: "https://shop.example/inner", frameAncestors: top });
    // A frame in a frame needs every frame from another Site it sits in.
    begin("https://shop.example/deep", { frameId: 7, documentUrl: "https://shop.example/deep", frameAncestors: [{ url: "https://pay.example/widget" }, ...top] });

    const without = requests.list({}, on("shop.example"));
    expect(without.requests.map((r) => r.id)).toEqual([3]);
    expect(without.hidden).toBe(3);
    expect(requests.get(2, on("shop.example"))).toBeUndefined();
    expect(requests.frameUrls("shop.example")).toEqual(["https://pay.example/widget"]);

    const allowed = requests.list({}, on("shop.example", ["pay.example"]));
    expect(allowed.requests.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(allowed.hidden).toBe(0);
  });

  it("takes a frame's page from its top ancestor, so a late frame request of the page before stays that page's", () => {
    const { requests, begin } = log();
    begin("https://bank.example/", { type: "main_frame", documentUrl: undefined });
    begin("https://ads.example/x", { frameId: 3, documentUrl: "https://ads.example/frame", frameAncestors: [{ url: PAGE }] });

    expect(requests.list({}, on("bank.example", ["ads.example"])).requests.map((r) => r.id)).toEqual([1]);
    expect(requests.list({}, on("shop.example", ["ads.example"])).requests.map((r) => r.id)).toEqual([2]);
  });

  it("lets the oldest requests go once the log holds too many characters", () => {
    const requests = new RequestLog(PAGE, 500, 10_000);
    for (let i = 1; i <= 10; i++) {
      requests.begin({ requestId: String(i), url: `https://shop.example/${i}`, method: "GET", type: "xmlhttprequest", frameId: 0, documentUrl: PAGE });
      requests.sent(String(i), [{ name: "X-Big", value: "v".repeat(1_900) }]);
    }

    const listed = requests.list({}, on("shop.example"));
    expect(listed.requests.length).toBeLessThan(10);
    expect(listed.requests.at(-1)!.id).toBe(10);
    expect(listed.dropped).toBe(10 - listed.requests.length);
  });

  it("never cuts between the halves of a surrogate pair", () => {
    expect(cut("ab😀cd", 4)).toBe("ab…");
    expect(cut("abcdef", 4)).toBe("abc…");
  });
});

describe("RequestLog bodies", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const shop = on("shop.example");

  /** A fetch on PAGE whose response headers have arrived with this Content-Type, if any, and whose body is watched. */
  function answered(contentType: string | undefined, sizeOf?: (log: RequestLog) => void) {
    const { requests, begin } = log();
    const id = begin("https://shop.example/api/cart");
    requests.watchBody(id);
    requests.headersReceived(id, { statusCode: 200, headers: contentType === undefined ? [] : [{ name: "Content-Type", value: contentType }] });
    sizeOf?.(requests);
    return { requests, id, begin };
  }

  it("keeps a JSON body as it streams in chunks, and gives it only when asked", () => {
    const { requests, id } = answered("application/json; charset=utf-8");
    expect(requests.bodyData(id, bytes('{"items": '))).toBe(true);
    expect(requests.get(1, shop, { body: true })?.body).toEqual({ kind: "none", reason: "pending" });
    expect(requests.bodyData(id, bytes("[1, 2, 3]}"))).toBe(true);
    requests.bodyEnd(id);
    requests.completed(id, { statusCode: 200, size: 20, fromCache: false });

    expect(requests.get(1, shop, { body: true })?.body).toEqual({
      kind: "text",
      mimeType: "application/json",
      text: '{"items": [1, 2, 3]}',
      bytes: 20,
      truncated: false,
    });
    expect(requests.get(1, shop)?.body).toBeUndefined();
  });

  it("keeps HTML, text, JavaScript and XML bodies, and decodes them by their charset", () => {
    for (const type of ["text/html", "text/plain", "text/javascript", "application/javascript", "application/xml", "image/svg+xml", "application/ld+json"]) {
      const { requests, id } = answered(type);
      requests.bodyData(id, bytes("<x/>"));
      requests.bodyEnd(id);
      expect(requests.get(1, shop, { body: true })?.body, type).toMatchObject({ kind: "text", text: "<x/>" });
    }
    const { requests, id } = answered("text/plain; charset=ISO-8859-1");
    requests.bodyData(id, new Uint8Array([0x63, 0x61, 0x66, 0xe9]));
    requests.bodyEnd(id);
    expect(requests.get(1, shop, { body: true })?.body).toMatchObject({ text: "café" });
  });

  it("cuts a long body at MAX_BODY_BYTES, never between the bytes of a character, and counts its full size", () => {
    const { requests, id } = answered("text/plain");
    expect(requests.bodyData(id, bytes("a".repeat(MAX_BODY_BYTES - 1)))).toBe(true);
    expect(requests.bodyData(id, bytes("é and more"))).toBe(true);
    expect(requests.get(1, shop, { body: true })?.body).toMatchObject({ kind: "text", truncated: true });
    requests.bodyEnd(id);
    // Firefox reports a size of 0 for a response a filter read.
    requests.completed(id, { statusCode: 200, size: 0, fromCache: false });
    expect(requests.get(1, shop)?.size).toBe(MAX_BODY_BYTES - 1 + bytes("é and more").length);

    const body = requests.get(1, shop, { body: true })?.body;
    expect(body).toMatchObject({ kind: "text", bytes: MAX_BODY_BYTES, truncated: true });
    expect(body?.kind === "text" && body.text).toBe("a".repeat(MAX_BODY_BYTES - 1));
  });

  it("keeps a chunk that came before the headers, and decides what it is once they are in", () => {
    const text = log();
    const early = text.begin("https://shop.example/api/early");
    text.requests.watchBody(early);
    expect(text.requests.bodyData(early, bytes("[1]"))).toBe(true);
    text.requests.headersReceived(early, { statusCode: 200, headers: [{ name: "Content-Type", value: "application/json" }] });
    text.requests.bodyEnd(early);
    expect(text.requests.get(1, shop, { body: true })?.body).toMatchObject({ kind: "text", mimeType: "application/json", text: "[1]" });

    const image = log();
    const png = image.begin("https://shop.example/logo.png");
    image.requests.watchBody(png);
    expect(image.requests.bodyData(png, new Uint8Array([0x89, 0x50]))).toBe(true);
    image.requests.headersReceived(png, { statusCode: 200, headers: [{ name: "Content-Type", value: "image/png" }] });
    expect(image.requests.bodyData(png, new Uint8Array([0x4e, 0x47]))).toBe(true);
    expect(image.requests.get(1, shop, { body: true })?.body).toEqual({ kind: "binary", mimeType: "image/png" });
  });

  it("describes a binary body by its type, keeping none of it", () => {
    const { requests, id } = answered("application/octet-stream");
    requests.bodyData(id, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    requests.bodyEnd(id);
    requests.completed(id, { statusCode: 200, size: 0, fromCache: false });
    expect(requests.get(1, shop, { body: true })).toMatchObject({ size: 4, body: { kind: "binary", mimeType: "application/octet-stream" } });

    const untyped = answered(undefined);
    untyped.requests.bodyData(untyped.id, bytes("??"));
    expect(untyped.requests.get(1, shop, { body: true })?.body).toEqual({ kind: "binary" });

    // Images, fonts and media are never read, only described.
    const { requests: images, begin } = log();
    const logo = begin("https://shop.example/logo.png", { type: "image" });
    images.completed(logo, { statusCode: 200, size: 300, fromCache: false, headers: [{ name: "Content-Type", value: "image/png" }] });
    expect(images.get(1, shop, { body: true })?.body).toEqual({ kind: "binary", mimeType: "image/png" });
  });

  it("says why there is no body: none came, a redirect, a failure, or a stream Firefox would not give", () => {
    const { requests, begin } = log();
    const empty = begin("https://shop.example/204");
    requests.watchBody(empty);
    requests.headersReceived(empty, { statusCode: 204 });
    requests.bodyEnd(empty);
    const failed = begin("https://shop.example/down");
    requests.watchBody(failed);
    requests.failed(failed, "NS_ERROR_CONNECTION_REFUSED");
    const unreadable = begin("https://shop.example/sw");
    requests.watchBody(unreadable);
    requests.bodyError(unreadable);
    const unwatched = begin("https://shop.example/ws");
    requests.completed(unwatched, { statusCode: 200, size: 0, fromCache: false, headers: [{ name: "Content-Type", value: "text/plain" }] });

    expect([1, 2, 3, 4].map((id) => requests.get(id, shop, { body: true })?.body)).toEqual([
      { kind: "empty" },
      { kind: "none", reason: "failed" },
      { kind: "none", reason: "unreadable" },
      { kind: "none", reason: "unreadable" },
    ]);
  });

  it("follows a redirect: the body belongs to the next hop", () => {
    const { requests, begin } = log();
    const id = begin("https://shop.example/old");
    requests.watchBody(id);
    requests.redirected(id, { statusCode: 302, redirectUrl: "https://shop.example/new" });
    requests.begin({ requestId: id, url: "https://shop.example/new", method: "GET", type: "xmlhttprequest", frameId: 0, documentUrl: PAGE });
    requests.headersReceived(id, { statusCode: 200, headers: [{ name: "content-type", value: "text/plain" }] });
    requests.bodyData(id, bytes("moved"));
    requests.bodyEnd(id);

    expect(requests.get(1, shop, { body: true })?.body).toEqual({ kind: "none", reason: "redirected" });
    expect(requests.get(2, shop, { body: true })?.body).toMatchObject({ kind: "text", text: "moved" });
  });

  it("lets the oldest bodies go once the tab keeps too many bytes of them, but keeps their requests", () => {
    const { requests, begin } = log();
    const count = Math.floor(MAX_TAB_BODY_BYTES / MAX_BODY_BYTES) + 1;
    for (let i = 0; i < count; i++) {
      const id = begin(`https://shop.example/${i}`);
      requests.watchBody(id);
      requests.headersReceived(id, { statusCode: 200, headers: [{ name: "Content-Type", value: "text/plain" }] });
      requests.bodyData(id, bytes("x".repeat(MAX_BODY_BYTES)));
      requests.bodyEnd(id);
    }

    expect(requests.get(1, shop, { body: true })?.body).toEqual({ kind: "none", reason: "let-go" });
    expect(requests.get(2, shop, { body: true })?.body).toMatchObject({ kind: "text" });
    expect(requests.get(count, shop, { body: true })?.body).toMatchObject({ kind: "text" });
  });

  it("forgets a body when its request goes, so a late chunk of it is not kept", () => {
    const { requests, begin } = log(1);
    const id = begin("https://shop.example/a");
    requests.watchBody(id);
    requests.headersReceived(id, { statusCode: 200, headers: [{ name: "Content-Type", value: "text/plain" }] });
    begin("https://shop.example/b");

    expect(requests.bodyData(id, bytes("late"))).toBe(false);
  });
});
