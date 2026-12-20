import { ExtensionMethods, RpcError, type RpcPeer } from "@quickbrownfox/protocol";
import { describe, expect, it, vi } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

// The Daemon's version, as the build sets it.
vi.hoisted(() => Object.assign(globalThis, { __QBF_VERSION__: "0.2.1" }));

/** What the 0.2.0 extension answers to a ping: it doesn't say which methods it has. */
const PING_0_2_0 = { extensionVersion: "0.2.0", browserVersion: "151.0" };
/** Every method this Daemon calls. */
const ALL = Object.values(ExtensionMethods);

/** A Session on tab 7 with an extension that answers `ping` so, and has only the methods in `answers`. */
function fixture(ping: object | (() => never), answers: Record<string, unknown> = {}) {
  const extension = {
    async call(method: string) {
      if (method === "extension.ping") return typeof ping === "function" ? ping() : ping;
      if (!Object.hasOwn(answers, method)) throw new RpcError("UNKNOWN_METHOD", `unknown method ${method}`);
      return answers[method];
    },
  } as unknown as RpcPeer;
  const session = new Session("Test App");
  session.currentTab = 7;
  return async (text: string) => {
    const reply = await callTool({ extension: () => extension, extensionPort: 1234, session }, BROWSER_TOOL.name, { commands: text });
    return { text: reply.content.map((c) => c.text).join(""), isError: reply.isError === true };
  };
}

describe("a step the extension has no method for", () => {
  it("names the 0.2.0 extension as the older half and says how to update it", async () => {
    const browser = fixture(PING_0_2_0);

    const reply = await browser("get links");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/add-on in Firefox \(0\.2\.0\) is older than the Daemon \(0\.2\.1\)/);
    expect(reply.text).toMatch(/about:addons.*Check for Updates/);
    expect(reply.text).not.toMatch(/unknown method|page\.links/);
  });

  it("names the Daemon when the newer half is the extension, which has dropped the method", async () => {
    const browser = fixture({ ...PING_0_2_0, extensionVersion: "0.9.0", methods: ALL.filter((m) => m !== "page.links") });

    const reply = await browser("get links");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/Daemon \(0\.2\.1\) is older than the add-on in Firefox \(0\.9\.0\)/);
    expect(reply.text).toMatch(/restart their AI app/);
    expect(reply.text).not.toMatch(/about:addons/);
  });

  it("says the extension is not connected when the link drops before it gives its version", async () => {
    const browser = fixture(() => {
      throw new RpcError("NOT_CONNECTED", "extension disconnected");
    });

    const reply = await browser("get links");

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/extension not connected/);
  });

  it("leaves the steps the 0.2.0 extension can do as they were", async () => {
    const browser = fixture(PING_0_2_0, { [ExtensionMethods.text]: { text: "Hello", cut: 0 } });

    expect(await browser("get text")).toEqual({ text: "✓ get text\nHello", isError: false });
  });
});

describe("status", () => {
  it("names both versions", async () => {
    const browser = fixture({ extensionVersion: "0.2.1", browserVersion: "151.0", methods: ALL });

    const reply = await browser("status");

    expect(reply).toEqual({
      text: "✓ status\nextension connected (QuickBrownFox 0.2.1, browser 151.0), Daemon 0.2.1 on port 1234",
      isError: false,
    });
  });

  it.each(["0.2.0", "0.3.0"])("gives no warning for an extension %s that has every method the Daemon calls", async (extensionVersion) => {
    const browser = fixture({ extensionVersion, browserVersion: "151.0", methods: [...ALL, "page.later"] });

    const reply = await browser("status");

    expect(reply.text).toBe(`✓ status\nextension connected (QuickBrownFox ${extensionVersion}, browser 151.0), Daemon 0.2.1 on port 1234`);
  });

  it("stays a success with an extension that lacks a method, and says which half to update", async () => {
    const reply = await fixture(PING_0_2_0)("status");

    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/QuickBrownFox 0\.2\.0, browser 151\.0\), Daemon 0\.2\.1 on port 1234\n/);
    expect(reply.text).toMatch(/add-on in Firefox \(0\.2\.0\) is older than the Daemon \(0\.2\.1\).*about:addons/);
  });
});
