import { ExtensionMethods, type BodyAbsence, type RequestDetail, type RequestsResult, type ResponseBody, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

/** A Session on tab 7 whose fake extension answers `tab.requests` with `answer`; every call's params are recorded. */
function fixture(answer: RequestsResult) {
  const calls: Record<string, unknown>[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      if (method !== ExtensionMethods.requests) throw new Error(`unexpected ${method}`);
      calls.push(params);
      return answer;
    },
  } as unknown as RpcPeer;
  const session = new Session("Test App");
  session.currentTab = 7;
  const engine = { extension: () => extension, extensionPort: 1234, session };
  const browser = async (text: string) => {
    const reply = await callTool(engine, BROWSER_TOOL.name, { commands: text });
    return { text: reply.content.map((c) => c.text).join(""), isError: reply.isError === true };
  };
  return { calls, browser };
}

const list = (requests: Extract<RequestsResult, { kind: "list" }>["requests"], more: Partial<Extract<RequestsResult, { kind: "list" }>> = {}): RequestsResult => ({
  kind: "list",
  started: false,
  requests,
  matched: requests.length,
  dropped: 0,
  hidden: 0,
  ...more,
});

describe("requests", () => {
  it("says capture has just started on the first ask, as earlier requests are not known", async () => {
    const { calls, browser } = fixture(list([], { started: true }));

    const reply = await browser("requests");

    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/^✓ requests\nCapture of this tab's requests started just now: requests made before it are not known\./);
    expect(calls).toEqual([{ session: expect.anything(), tabId: 7 }]);
  });

  it("lists each request with its id, method, status, type, size and URL", async () => {
    const { browser } = fixture(
      list([
        { id: 3, method: "GET", url: "http://qbf.test/api/data.json", type: "fetch", state: "done", status: 200, size: 1536, fromCache: false },
        { id: 4, method: "POST", url: "http://qbf.test/api/save", type: "fetch", state: "pending" },
        { id: 5, method: "GET", url: "http://down.test/x.js", type: "script", state: "failed", error: "NS_ERROR_UNKNOWN_HOST" },
        { id: 6, method: "GET", url: "http://qbf.test/old", type: "document", state: "redirected", status: 301, redirectedTo: "http://qbf.test/new" },
        { id: 7, method: "GET", url: "http://qbf.test/logo.png", type: "image", state: "done", status: 200, size: 0, fromCache: true },
      ]),
    );

    expect((await browser("requests")).text).toBe(
      [
        "✓ requests",
        "3 GET 200 fetch 1.5 kB http://qbf.test/api/data.json",
        "4 POST pending fetch http://qbf.test/api/save",
        "5 GET failed script http://down.test/x.js (NS_ERROR_UNKNOWN_HOST)",
        "6 GET 301 document http://qbf.test/old → http://qbf.test/new",
        "7 GET 200 image (cache) http://qbf.test/logo.png",
      ].join("\n"),
    );
  });

  it("sends the filters to the extension", async () => {
    const { calls, browser } = fixture(list([]));

    const reply = await browser('requests --failed --type xhr --method post --url "/api"');

    expect(reply.text).toBe("✓ requests --failed --type xhr --method post --url /api\nno matching requests");
    expect(calls[0]).toEqual({ session: expect.anything(), tabId: 7, filter: { failed: true, type: "fetch", method: "post", url: "/api" } });
  });

  it("refuses an unknown type before any step runs", async () => {
    const { calls, browser } = fixture(list([]));

    const reply = await browser("requests --type bogus");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/requests: unknown --type "bogus", expected one of: document, frame, fetch, xhr/);
    expect(calls).toEqual([]);
  });

  it("says when more requests match than it shows, and when the buffer let some go", async () => {
    const { browser } = fixture(
      list([{ id: 600, method: "GET", url: "http://qbf.test/a", type: "fetch", state: "pending" }], { matched: 150, dropped: 100 }),
    );

    expect((await browser("requests")).text).toBe(
      [
        "✓ requests",
        "600 GET pending fetch http://qbf.test/a",
        "[150 matching requests: only the newest 1 shown. Use --type, --failed, --method or --url to see fewer]",
        "[100 older requests of this page were let go: at most the newest 500 are kept]",
      ].join("\n"),
    );
  });

  it("counts the requests made in frames from Sites the agent may not read", async () => {
    const { browser } = fixture(list([], { hidden: 3 }));

    expect((await browser("requests")).text).toBe(
      "✓ requests\nno requests yet on this page\n[3 requests made in frames from other Sites not shown: they need those Sites' own Read consent]",
    );
  });

  it("cuts a long URL in the list", async () => {
    const url = `http://qbf.test/?q=${"x".repeat(500)}`;
    const { browser } = fixture(list([{ id: 1, method: "GET", url, type: "fetch", state: "pending" }]));

    const line = (await browser("requests")).text.split("\n")[1]!;
    expect(line.length).toBeLessThan(250);
    expect(line.endsWith("…")).toBe(true);
  });

  it("shows one request in full, headers included", async () => {
    const { calls, browser } = fixture({
      kind: "request",
      started: false,
      request: {
        id: 3,
        method: "GET",
        url: "http://qbf.test/api/data.json",
        type: "fetch",
        state: "done",
        status: 200,
        statusLine: "HTTP/1.1 200 OK",
        size: 12,
        fromCache: false,
        requestHeaders: [
          { name: "Accept", value: "*/*" },
          { name: "Cookie", value: "[redacted]" },
        ],
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      },
    });

    expect((await browser("requests 3")).text).toBe(
      [
        "✓ requests 3",
        "request 3: GET http://qbf.test/api/data.json",
        "type: fetch",
        "status: HTTP/1.1 200 OK",
        "size: 12 B",
        "request headers:",
        "  Accept: */*",
        "  Cookie: [redacted]",
        "response headers:",
        "  Content-Type: application/json",
      ].join("\n"),
    );
    expect(calls[0]).toEqual({ session: expect.anything(), tabId: 7, id: 3 });
  });

  it("fails for an id the page has no request for", async () => {
    const { browser } = fixture({ kind: "request", started: false });

    const reply = await browser("requests 99");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/this page has no request 99/);
  });

  it("refuses filters with an id, and an id that is not a number", async () => {
    const { browser } = fixture({ kind: "request", started: false });

    expect((await browser("requests 3 --failed")).text).toMatch(/requests <id>: takes no filters/);
    expect((await browser("requests abc")).text).toMatch(/requests: "abc" is not a request id/);
  });

  it("is documented by help", async () => {
    const { browser } = fixture(list([]));

    const help = (await browser("help requests")).text;
    expect(help).toMatch(/Usage: requests \[<id>\] \[--failed\] \[--type <type>\] \[--method <method>\] \[--url <text>\] \[--body\]/);
    expect(help).toMatch(/redacted/);
    expect(help).toMatch(/Read consent/);
    expect(help).toMatch(/requests <id> --body/);
    expect(help).toMatch(/--body {2}with an id: show the response body too/);
  });

  describe("--body", () => {
    const detail = (body: ResponseBody, more: Partial<RequestDetail> = {}): RequestsResult => ({
      kind: "request",
      started: false,
      request: { id: 3, method: "GET", url: "http://qbf.test/api/data.json", type: "fetch", state: "done", status: 200, size: 20, ...more, body },
    });

    it("asks for the body and shows it after the request", async () => {
      const { calls, browser } = fixture(detail({ kind: "text", mimeType: "application/json", text: '{"items": [1, 2, 3]}', bytes: 20, truncated: false }));

      expect((await browser("requests 3 --body")).text).toBe(
        [
          "✓ requests 3 --body",
          "request 3: GET http://qbf.test/api/data.json",
          "type: fetch",
          "status: 200",
          "size: 20 B",
          "body (application/json, 20 B):",
          '{"items": [1, 2, 3]}',
        ].join("\n"),
      );
      expect(calls[0]).toEqual({ session: expect.anything(), tabId: 7, id: 3, body: true });
    });

    it("says when a body was cut, and describes a binary or empty body", async () => {
      const cut = await fixture(detail({ kind: "text", mimeType: "text/plain", text: "xxx", bytes: 20_480, truncated: true }, { size: 100_000 })).browser("requests 3 --body");
      expect(cut.text).toMatch(/\nbody \(text\/plain, cut: only the first 20\.0 kB of 97\.7 kB were kept\):\nxxx\n\[body cut at 20\.0 kB: QuickBrownFox keeps at most 20\.0 kB of a response body\]$/);

      const binary = await fixture(detail({ kind: "binary", mimeType: "image/png" }, { size: 1536 })).browser("requests 3 --body");
      expect(binary.text).toMatch(/\nbody: image\/png, 1\.5 kB, not text, so not shown$/);
      const untyped = await fixture(detail({ kind: "binary" })).browser("requests 3 --body");
      expect(untyped.text).toMatch(/\nbody: no Content-Type, 20 B, so not shown$/);

      expect((await fixture(detail({ kind: "empty" })).browser("requests 3 --body")).text).toMatch(/\nbody: empty$/);
    });

    it("says why there is no body", async () => {
      const why = async (reason: BodyAbsence) => (await fixture(detail({ kind: "none", reason })).browser("requests 3 --body")).text.split("\n").at(-1);

      expect(await why("pending")).toBe("body: still arriving. Run `requests 3 --body` again once the request is done.");
      expect(await why("redirected")).toBe("body: none, the response was a redirect. The next hop is a request of its own.");
      expect(await why("failed")).toBe("body: none, the request failed.");
      expect(await why("let-go")).toBe("body: let go, this tab keeps at most 2.0 MB of response bodies, the newest.");
      expect(await why("unreadable")).toBe("body: not readable, Firefox did not let QuickBrownFox read it as it arrived.");
    });

    it("says a request made before capture started has no body", async () => {
      const reply = await fixture({ kind: "request", started: true }).browser("requests 3 --body");

      expect(reply.isError).toBe(true);
      expect(reply.text).toMatch(/capture of this tab's requests started just now, so it has no request 3 yet\. Bodies are kept only for requests made after capture started/);
    });

    it("says a request it does not know may have been made before capture started", async () => {
      const reply = await fixture({ kind: "request", started: false }).browser("requests 99 --body");

      expect(reply.isError).toBe(true);
      expect(reply.text).toMatch(/this page has no request 99\..* Requests made before capture started are not listed, and have no body\./);
    });

    it("needs a request id", async () => {
      const reply = await fixture(list([])).browser("requests --body");

      expect(reply.isError).toBe(true);
      expect(reply.text).toMatch(/requests --body: give a request id, as in `requests 3 --body`/);
    });
  });
});
