import { CONSENT_WAIT_MS, ErrorCodes, RpcError, type RpcHandler } from "@quickbrownfox/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Consent } from "../src/consent.ts";
import { NoConsentError, waitingForConsent } from "../src/consent-wait.ts";
import { decide, siteOf } from "../src/policy.ts";

const SESSION = { id: "s-aaaaaa11", app: "Test App" };
const TAB = 3;

type Updated = (tabId: number, change: { url?: string }, tab: unknown) => void;

/** The WebExtension APIs a wait uses, and the one tab, which a test can move or close. */
function fakeBrowser() {
  const stored: Record<string, unknown> = {};
  let url: string | undefined = "https://qbf.test/";
  const updated = new Set<Updated>();
  const removed = new Set<(tabId: number) => void>();
  (globalThis as { browser?: unknown }).browser = {
    storage: { local: { get: async () => stored, set: async (items: object) => void Object.assign(stored, items) } },
    browserAction: { setBadgeText: async () => {}, setTitle: async () => {} },
    tabs: {
      get: async (id: number) => {
        if (url === undefined || id !== TAB) throw new Error("no such tab");
        return { id, url };
      },
      onUpdated: { addListener: (l: Updated) => updated.add(l), removeListener: (l: Updated) => updated.delete(l) },
      onRemoved: { addListener: (l: () => void) => removed.add(l), removeListener: (l: () => void) => removed.delete(l) },
    },
  };
  return {
    url: () => url,
    listeners: () => updated.size + removed.size,
    move(to: string) {
      url = to;
      for (const listener of updated) listener(TAB, { url: to }, {});
    },
    close() {
      url = undefined;
      for (const listener of removed) listener(TAB);
    },
  };
}

let page: ReturnType<typeof fakeBrowser>;
let consent: Consent;
/** The URLs of the pages the step ran on, past the policy. */
let ran: string[];
let again: ReturnType<typeof vi.fn<(params: unknown) => Promise<void>>>;

beforeEach(() => {
  vi.useFakeTimers();
  page = fakeBrowser();
  consent = new Consent(() => {});
  ran = [];
  again = vi.fn<(params: unknown) => Promise<void>>(async () => {});
});
afterEach(() => vi.useRealTimers());

/** A step that uses the tab's page, asking the real policy as `AgentTabs` does. */
const step = (action: "read" | "interact"): RpcHandler => async () => {
  const url = page.url();
  if (url === undefined) throw new RpcError(ErrorCodes.tabClosed, "the tab was closed.");
  const decision = decide(await consent.state(), { action, session: { id: SESSION.id, popupTabIds: [TAB] }, tab: { id: TAB, url } });
  if (!decision.allow) {
    const asked = decision.code === ErrorCodes.noConsent ? await consent.request(decision.site!, decision.level!, SESSION) : undefined;
    throw asked ? new NoConsentError(decision.message, asked, url) : new RpcError(decision.code, decision.message);
  }
  ran.push(url);
  return siteOf(url);
};
const read = step("read");
const interact = step("interact");

/** Runs the step, and follows how it ended. */
function start(params: object = { consentWaitMs: CONSENT_WAIT_MS }, method = "page.text", handler: RpcHandler = read) {
  const outcome: { result?: unknown; error?: RpcError } = {};
  const call = waitingForConsent(method, handler, consent, again)({ session: SESSION, tabId: TAB, ...params }) as Promise<unknown>;
  call.then((result) => (outcome.result = result), (error: RpcError) => (outcome.error = error));
  return outcome;
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("a step without consent", () => {
  it("runs once the user allows the Site", async () => {
    const step = start();
    await pass(20_000);
    expect(step).toEqual({});
    await consent.allowRead("qbf.test");
    await pass(0);
    expect(step).toEqual({ result: "qbf.test" });
    expect(ran).toEqual(["https://qbf.test/"]);
    expect(page.listeners()).toBe(0);
  });

  it("fails at once when the user says no, and tells the agent not to ask again", async () => {
    const step = start();
    await pass(1_000);
    await consent.deny("qbf.test");
    await pass(0);
    expect(step.error).toMatchObject({ code: "DENIED" });
    expect(step.error!.message).toMatch(/the user said no to Read consent for qbf\.test\b.*Don't ask them again/s);
    expect(ran).toEqual([]);
  });

  it("fails with the usual message once the wait is over, leaving the request in the popup", async () => {
    const step = start();
    await pass(CONSENT_WAIT_MS - 1);
    expect(step).toEqual({});
    await pass(1);
    expect(step.error).toMatchObject({ code: "NO_CONSENT" });
    expect(step.error!.message).toMatch(/^no Read consent for qbf\.test\. Ask the user to allow it/);
    expect((await consent.view()).pending).toHaveLength(1);
    expect(page.listeners()).toBe(0);
    // An answer that comes too late runs nothing.
    await consent.allowRead("qbf.test");
    await pass(1_000);
    expect(ran).toEqual([]);
  });

  it("waits only as long as the Daemon says it can, and never longer than the limit", async () => {
    const short = start({ consentWaitMs: 4_000 });
    const long = start({ consentWaitMs: 600_000 });
    await pass(4_000);
    expect(short.error).toMatchObject({ code: "NO_CONSENT" });
    expect(long).toEqual({});
    await pass(CONSENT_WAIT_MS - 4_000);
    expect(long.error).toMatchObject({ code: "NO_CONSENT" });
  });

  it.each([[{}], [{ consentWaitMs: 0 }], [{ consentWaitMs: "soon" }], [{ consentWaitMs: Number.NaN }]])(
    "fails at once for a Daemon that sends %j, as one from before 0.3 does",
    async (params) => {
      const step = start(params);
      await pass(0);
      expect(step.error).toMatchObject({ code: "NO_CONSENT" });
    },
  );

  it("fails at once while the user has waiting off", async () => {
    await consent.setWaits(false);
    const step = start();
    await pass(0);
    expect(step.error).toMatchObject({ code: "NO_CONSENT" });
  });

  it("never runs once the user blocks the Site", async () => {
    const step = start();
    await pass(1_000);
    await consent.block("qbf.test");
    await pass(0);
    expect(step.error).toMatchObject({ code: "BLOCKED" });
    expect(ran).toEqual([]);
  });

  it.each<[string, () => unknown]>([
    ["Stop, even if the user then resumes", () => consent.endSteps()],
    ["the end of its Session", () => consent.endSession(SESSION.id)],
    ["a lost link", () => consent.endAllSessions()],
  ])("never runs after %s, whatever the user then allows", async (_, end) => {
    const step = start();
    await pass(1_000);
    await end();
    await pass(0);
    expect(step.error).toMatchObject({ code: "NO_CONSENT" });
    await consent.allowRead("qbf.test");
    await pass(1_000);
    expect(ran).toEqual([]);
  });

  it("doesn't start to wait if its Session ended while it was still working", async () => {
    let refuse!: () => void;
    const working = new Promise<void>((resolve) => (refuse = resolve));
    const step = start(undefined, "page.wait", async (params) => {
      await working;
      return read(params);
    });
    await pass(0);
    await consent.endSession(SESSION.id);
    refuse();
    await pass(0);
    expect(step.error).toMatchObject({ code: "NO_CONSENT" });
    await consent.allowRead("qbf.test");
    await pass(1_000);
    expect(ran).toEqual([]);
  });

  it("goes on waiting when another Session ends", async () => {
    const step = start();
    await pass(1_000);
    await consent.endSession("s-other");
    await pass(0);
    expect(step).toEqual({});
  });

  it("fails at once when the user turns waiting off meanwhile", async () => {
    const step = start();
    await pass(1_000);
    await consent.setWaits(false);
    await pass(0);
    expect(step.error).toMatchObject({ code: "NO_CONSENT" });
  });

  it("fails at once when the user turns Interaction off meanwhile, if it needs Interact consent", async () => {
    const step = start(undefined, "page.click", interact);
    await pass(1_000);
    expect((await consent.view()).pending).toMatchObject([{ site: "qbf.test", level: "interact" }]);
    await consent.setInteraction(false);
    await pass(0);
    expect(step.error).toMatchObject({ code: "INTERACTION_OFF" });
    expect((await consent.view()).pending).toEqual([]);
    await consent.setInteraction(true);
    await pass(1_000);
    expect(ran).toEqual([]);
  });

  it("goes on waiting for Read consent when the user turns Interaction off", async () => {
    const step = start();
    await pass(1_000);
    await consent.setInteraction(false);
    await pass(1_000);
    expect(step).toEqual({});
    await consent.allowRead("qbf.test");
    await pass(0);
    expect(step).toEqual({ result: "qbf.test" });
  });

  it("fails at once when the user makes the Site read-only meanwhile, if it needs Interact consent", async () => {
    const step = start(undefined, "page.click", interact);
    await pass(1_000);
    await consent.makeReadOnly("qbf.test");
    await pass(0);
    expect(step.error).toMatchObject({ code: "READ_ONLY" });
    expect((await consent.view()).pending).toEqual([]);
    await consent.liftReadOnly("qbf.test");
    await pass(1_000);
    expect(ran).toEqual([]);
  });

  it("goes on waiting for Read consent when the user makes the Site read-only", async () => {
    const step = start();
    await pass(1_000);
    await consent.makeReadOnly("qbf.test");
    await pass(1_000);
    expect(step).toEqual({});
    await consent.allowRead("qbf.test");
    await pass(0);
    expect(step).toEqual({ result: "qbf.test" });
  });

  it("ends its wait for a frame's Site when the user blocks the page's", async () => {
    const step = start(undefined, "page.text", async () => {
      const decision = decide(await consent.state(), {
        action: "read-frame",
        session: { id: SESSION.id },
        tab: { id: TAB, url: page.url()! },
        frame: { url: "https://pay.test/" },
      });
      if (decision.allow) return "read";
      const asked = decision.code === ErrorCodes.noConsent ? await consent.request(decision.site!, decision.level!, SESSION) : undefined;
      throw asked ? new NoConsentError(decision.message, asked, page.url()!) : new RpcError(decision.code, decision.message);
    });
    await consent.allowRead("qbf.test");
    await pass(1_000);
    expect((await consent.view()).pending).toMatchObject([{ site: "pay.test" }]);
    await consent.block("qbf.test");
    await pass(0);
    expect(step.error).toMatchObject({ code: "BLOCKED" });
  });

  it("fails at once for any other reason, and for a method that can't be run again", async () => {
    const other = start(undefined, "page.text", async () => {
      throw new RpcError(ErrorCodes.noConsent, "the user has not yet let QuickBrownFox share data.");
    });
    const navigate = start(undefined, "tab.navigate");
    await pass(0);
    expect(other.error).toMatchObject({ code: "NO_CONSENT" });
    expect(navigate.error).toMatchObject({ code: "NO_CONSENT" });
  });
});

describe("a page that changes while a step waits", () => {
  it("counts the consent of the Site it moved to", async () => {
    await consent.request("other.test", "read", SESSION);
    await consent.allowRead("other.test");
    const step = start();
    await pass(1_000);
    page.move("https://other.test/");
    await pass(0);
    expect(step).toEqual({ result: "other.test" });
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("is not read under the consent of the Site it left, and all its waits share one limit", async () => {
    const step = start();
    await pass(30_000);
    page.move("https://other.test/");
    await consent.allowRead("qbf.test");
    await pass(10_000);
    expect(step).toEqual({});
    await pass(5_000);
    expect(step.error!.message).toMatch(/^no Read consent for other\.test\./);
    expect(ran).toEqual([]);
  });

  it("goes on waiting while the page stays on its Site", async () => {
    const step = start();
    await pass(1_000);
    page.move("https://www.qbf.test/next");
    await pass(1_000);
    expect(step).toEqual({});
    expect(again).not.toHaveBeenCalled();
    await consent.allowRead("qbf.test");
    await pass(0);
    expect(ran).toEqual(["https://www.qbf.test/next"]);
  });

  it("fails at once when its tab is closed", async () => {
    const step = start();
    await pass(1_000);
    page.close();
    await pass(0);
    expect(step.error).toMatchObject({ code: "TAB_CLOSED" });
  });
});

it("gives a step's own work no more time than before, so a page that hangs is told of at once", async () => {
  const step = start(undefined, "page.text", () => new Promise(() => {}));
  await pass(29_999);
  expect(step).toEqual({});
  await pass(1);
  expect(step.error).toMatchObject({ code: "TIMEOUT" });
});
