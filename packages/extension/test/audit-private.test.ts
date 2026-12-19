import { ErrorCodes, RpcError } from "@quickbrownfox/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "../src/audit-view.ts";
import { AuditLog, MAX_ENTRIES } from "../src/audit.ts";
import { fakeStorage } from "./fake-storage.ts";

const session = { id: "s-0123456789abcdef", app: "Test App" };
const NORMAL = 1;
const PRIVATE = 2;

afterEach(() => void vi.restoreAllMocks());

/** A Firefox with one tab in a normal window and one in a private window, and the audit log of an extension in it. */
function firefox({ allowedInPrivate = true, stored = [] as AuditEntry[] } = {}) {
  const storage = fakeStorage();
  if (stored.length > 0) storage.stored.auditLog = stored;
  const tabs = new Map([
    [NORMAL, { url: "https://normal.test/", incognito: false }],
    [PRIVATE, { url: "https://private.test/", incognito: true }],
  ]);
  const state = {
    tabs,
    /** Firefox's current window. */
    current: { incognito: false, type: "normal" },
    /** Where a goto that failed had its tab, or would have opened it, if anywhere yet. */
    gotoWindow: undefined as { incognito: boolean } | undefined,
    gotoWindowFails: false,
  };
  Object.assign((globalThis as { browser?: object }).browser!, {
    tabs: {
      get: async (id: number) => {
        const tab = state.tabs.get(id);
        if (tab === undefined) throw new Error(`Invalid tab ID: ${id}`);
        return tab;
      },
    },
    windows: { getLastFocused: async () => state.current },
    extension: { isAllowedIncognitoAccess: async () => allowedInPrivate },
  });
  const log = new AuditLog(() => {}, async () => {
    if (state.gotoWindowFails) throw new Error("no such window");
    return state.gotoWindow;
  });
  let now = Date.UTC(2026, 11, 10, 12);
  return {
    state,
    storage,
    log,
    /** Make a call, and wait until the log holds it. */
    async call(method: string, params: object, handler: () => Promise<unknown> = async () => ({})) {
      // Each call at a time of its own, so that the log has one order.
      vi.spyOn(Date, "now").mockReturnValue(++now);
      const { total } = await log.latest(0);
      await log.audited(method, handler)({ session, ...params }).catch(() => {});
      await vi.waitFor(async () => expect((await log.latest(0)).total).toBe(total + 1));
    },
    /** The commands the popup lists, newest first. */
    shown: async () => (await log.latest(100)).entries.map((e) => e.command),
    /** The commands storage holds, oldest first. */
    saved: () => ((storage.stored.auditLog ?? []) as AuditEntry[]).map((e) => e.command),
  };
}

describe("AuditLog: private windows", () => {
  it("lists a call in a private window, and never writes it to storage", async () => {
    const { call, shown, saved, storage } = firefox();
    await call("page.text", { tabId: NORMAL });
    await call("page.find", { tabId: PRIVATE, query: "private words" });
    await call("page.snapshot", { tabId: NORMAL });

    expect(await shown()).toEqual(["snapshot", 'find "private words"', "get text"]);
    await vi.waitFor(() => expect(saved()).toEqual(["get text", "snapshot"]));
    expect(storage.writes.join()).not.toMatch(/private/);
  });

  it("goes by the tab a goto ended in, whichever tab it named", async () => {
    const { call, shown, saved, storage } = firefox();
    await call("tab.navigate", { url: "https://one.test/" }, async () => ({ tabId: PRIVATE }));
    await call("tab.navigate", { url: "https://two.test/", tabId: NORMAL }, async () => ({ tabId: PRIVATE }));
    await call("tab.navigate", { url: "https://three.test/", tabId: PRIVATE }, async () => ({ tabId: NORMAL }));

    expect(await shown()).toEqual(["goto https://three.test/", "goto https://two.test/", "goto https://one.test/"]);
    await vi.waitFor(() => expect(saved()).toEqual(["goto https://three.test/"]));
    expect(storage.writes.join()).not.toMatch(/one|two/);
  });

  const fails = async () => {
    throw new RpcError(ErrorCodes.timeout, "the page did not finish loading.");
  };

  it("goes by the window a goto that failed was in, whichever is in front", async () => {
    const { call, shown, saved, storage, state } = firefox();
    state.gotoWindow = { incognito: true };
    await call("tab.navigate", { url: "https://secret.test/" }, fails);
    state.gotoWindow = { incognito: false };
    state.current = { incognito: true, type: "normal" };
    await call("tab.navigate", { url: "https://open.test/" }, fails);

    expect(await shown()).toEqual(["goto https://open.test/", "goto https://secret.test/"]);
    await vi.waitFor(() => expect(saved()).toEqual(["goto https://open.test/"]));
    expect(storage.writes.join()).not.toMatch(/secret/);
  });

  it("goes by Firefox's current window for a goto that failed before it had one", async () => {
    const { call, shown, saved, storage, state } = firefox();
    state.current = { incognito: true, type: "normal" };
    await call("tab.navigate", { url: "https://secret.test/" }, fails);
    state.current = { incognito: false, type: "normal" };
    await call("tab.navigate", { url: "https://open.test/" }, fails);

    expect(await shown()).toEqual(["goto https://open.test/", "goto https://secret.test/"]);
    await vi.waitFor(() => expect(saved()).toEqual(["goto https://open.test/"]));
    expect(storage.writes.join()).not.toMatch(/secret/);
  });

  const GONE = 99;

  it("does not save a call when it can't tell whether it was in a private window", async () => {
    const { call, shown, storage, state } = firefox();
    await call("page.find", { tabId: GONE, query: "words" });
    await call("page.find", { query: "no tab" });
    await call("tab.navigate", { url: "https://closed-since.test/" }, async () => ({ tabId: GONE }));
    // A new agent tab opens in a normal window, which may be another than a popup window in front.
    state.current = { incognito: false, type: "popup" };
    await call("tab.navigate", { url: "https://behind-a-popup.test/" }, fails);
    state.gotoWindowFails = true;
    await call("tab.navigate", { url: "https://window-gone.test/" }, fails);

    expect(await shown()).toEqual([
      "goto https://window-gone.test/",
      "goto https://behind-a-popup.test/",
      "goto https://closed-since.test/",
      'find "no tab"',
      'find "words"',
    ]);
    expect(storage.writes).toEqual([]);
  });

  it("saves a list of the tabs, which is about no window", async () => {
    const { call, saved, state } = firefox();
    state.current = { incognito: true, type: "normal" };
    await call("tab.list", {});
    await vi.waitFor(() => expect(saved()).toEqual(["tab list"]));
  });

  it("saves every call while the extension may not run in private windows", async () => {
    const { call, saved } = firefox({ allowedInPrivate: false });
    await call("page.text", { tabId: GONE });
    await call("tab.navigate", { url: "https://open.test/" }, async () => ({ tabId: GONE }));
    await vi.waitFor(() => expect(saved()).toEqual(["get text", "goto https://open.test/"]));
  });

  it("keeps only the saved calls across a restart", async () => {
    const { call, saved } = firefox();
    await call("page.text", { tabId: NORMAL });
    await call("page.snapshot", { tabId: PRIVATE });
    await vi.waitFor(() => expect(saved()).toEqual(["get text"]));

    const restarted = new AuditLog(() => {}, async () => undefined);
    expect((await restarted.latest(100)).entries.map((e) => e.command)).toEqual(["get text"]);
  });

  it("drops no saved call to make room for one in a private window", async () => {
    const before = Date.UTC(2026, 11, 10);
    const stored = Array.from({ length: MAX_ENTRIES - 1 }, (_, i): AuditEntry => ({ time: before + i, app: "Test App", session: session.id, command: `get value e${i}`, result: { ok: true } }));
    const { log, saved } = firefox({ stored });
    vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 10, 12));
    for (let i = 0; i < 3; i++) await log.audited("page.text", async () => ({}))({ session, tabId: PRIVATE });
    await log.audited("page.snapshot", async () => ({}))({ session, tabId: NORMAL });

    await vi.waitFor(() => expect(saved().at(-1)).toBe("snapshot"));
    expect(saved()).toHaveLength(10_000);
    expect(saved()[0]).toBe("get value e0");
    expect((await log.latest(100)).total).toBe(10_000);
  });
});
