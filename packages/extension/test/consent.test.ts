import { beforeEach, describe, expect, it } from "vitest";
import { Consent, type ConsentView } from "../src/consent.ts";

/** The two WebExtension APIs the Consent uses: local storage and the toolbar badge. */
function fakeBrowser() {
  const stored: Record<string, unknown> = {};
  const badge: { text: string; title: string | null } = { text: "", title: null };
  const api = {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in stored).map((k) => [k, structuredClone(stored[k])])),
        set: async (items: Record<string, unknown>) => void Object.assign(stored, structuredClone(items)),
        remove: async (key: string) => void delete stored[key],
      },
    },
    browserAction: {
      setBadgeText: async ({ text }: { text: string }) => void (badge.text = text),
      setTitle: async ({ title }: { title: string | null }) => void (badge.title = title),
    },
  };
  (globalThis as { browser?: unknown }).browser = api;
  return { stored, badge };
}

const A = { id: "s-aaaaaa11", app: "Test App" };
const B = { id: "s-bbbbbb22", app: "Test App" };
const C = { id: "s-cccccc33", app: "Other App" };

let fake: ReturnType<typeof fakeBrowser>;
let consent: Consent;
beforeEach(() => {
  fake = fakeBrowser();
  consent = new Consent(() => {});
});

const interactGrants = async () => (await consent.view()).grants.filter((g) => g.level === "interact");

describe("Interact consent requests and grants", () => {
  it("shows an Interact request apart from a Read request for the same Site, both on the badge", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.request("qbf.test", "interact", A);
    expect((await consent.view()).pending).toEqual([
      { site: "qbf.test", level: "read", apps: ["Test App"], sessions: [A] },
      { site: "qbf.test", level: "interact", apps: ["Test App"], sessions: [A] },
    ]);
    expect(fake.badge.text).toBe("2");
  });

  it("gives a This session grant to each Session waiting on the request, and to no other", async () => {
    await consent.request("qbf.test", "interact", A);
    await consent.request("qbf.test", "interact", C);
    await consent.allowInteract("qbf.test", "session", [A.id, C.id]);
    expect(await interactGrants()).toEqual([
      { site: "qbf.test", level: "interact", session: A },
      { site: "qbf.test", level: "interact", session: C },
    ]);
    const state = await consent.state();
    expect(state.grants.some((g) => g.level === "interact" && g.session?.id === B.id)).toBe(false);
    expect((await consent.view()).pending).toEqual([]);
  });

  it("stores an Always grant but never a This session grant", async () => {
    await consent.request("qbf.test", "interact", A);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    await consent.request("other.test", "interact", A);
    await consent.allowInteract("other.test", "always");
    expect(fake.stored.grants).toEqual([{ site: "other.test", level: "interact" }]);
    // A new background page reads back only what lasts.
    const reloaded = new Consent(() => {});
    expect((await reloaded.view()).grants).toEqual([{ site: "other.test", level: "interact" }]);
  });

  it("answers a Read request that the Interact grant covers", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.request("qbf.test", "read", C);
    await consent.request("qbf.test", "interact", A);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    // Other App still can't read: its Read request stays.
    expect((await consent.view()).pending).toEqual([{ site: "qbf.test", level: "read", apps: ["Test App", "Other App"], sessions: [C] }]);
    await consent.request("qbf.test", "interact", C);
    await consent.allowInteract("qbf.test", "always");
    expect((await consent.view()).pending).toEqual([]);
  });

  it("grants nothing on a Blocked site", async () => {
    await consent.request("qbf.test", "interact", A);
    await consent.block("qbf.test");
    await consent.allowInteract("qbf.test", "always");
    expect(await interactGrants()).toEqual([]);
  });

  it("ends a Session's This session grants with it, and its Interact requests once no Session waits", async () => {
    await consent.request("qbf.test", "interact", A);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    await consent.request("other.test", "interact", A);
    await consent.request("other.test", "read", A);
    await consent.endSession(A.id);
    expect(await interactGrants()).toEqual([]);
    // The Read request stays, still naming the App that asked.
    expect((await consent.view()).pending).toEqual([{ site: "other.test", level: "read", apps: ["Test App"], sessions: [] }]);
  });

  it("ends every This session grant and Interact request when every Session ends, keeping Always grants", async () => {
    await consent.request("qbf.test", "interact", A);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    await consent.request("other.test", "interact", B);
    await consent.allowInteract("other.test", "always");
    await consent.request("third.test", "interact", C);
    await consent.endAllSessions();
    expect(await interactGrants()).toEqual([{ site: "other.test", level: "interact" }]);
    expect((await consent.view()).pending).toEqual([]);
  });
});

describe("allowing Interact from a Read request", () => {
  it("gives a This session grant to each Session that asked to read, and answers the request", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.request("qbf.test", "read", C);
    await consent.allowInteract("qbf.test", "session", [A.id, C.id]);
    expect((await consent.view()).grants).toEqual([
      { site: "qbf.test", level: "interact", session: A },
      { site: "qbf.test", level: "interact", session: C },
    ]);
    expect((await consent.view()).pending).toEqual([]);
    expect(fake.badge.text).toBe("");
  });

  it("covers only the Sessions the user was shown, when others wait on the Site's Interact request", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.request("qbf.test", "interact", A);
    await consent.request("qbf.test", "interact", B);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    expect((await interactGrants()).map((g) => g.session)).toEqual([A]);
    // B still can't act: the Interact request stays, for B alone.
    expect((await consent.view()).pending).toEqual([{ site: "qbf.test", level: "interact", apps: ["Test App"], sessions: [B] }]);
  });

  it("answers the Site's Interact request too once it covers every Session waiting on it", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.request("qbf.test", "read", C);
    await consent.request("qbf.test", "interact", A);
    await consent.allowInteract("qbf.test", "session", [A.id, C.id]);
    expect((await consent.view()).pending).toEqual([]);
  });

  it("leaves out a Session that asked after the user was shown the request, which keeps waiting", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.request("qbf.test", "read", C);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    expect((await interactGrants()).map((g) => g.session)).toEqual([A]);
    expect((await consent.view()).pending.map((p) => p.sessions)).toEqual([[C]]);
  });

  it("grants nothing to a Session that has ended or never asked, and keeps the request to answer", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.endSession(A.id);
    await consent.allowInteract("qbf.test", "session", [A.id, B.id]);
    expect((await consent.view()).grants).toEqual([]);
    expect((await consent.view()).pending).toEqual([{ site: "qbf.test", level: "read", apps: ["Test App"], sessions: [] }]);
  });

  it("ends with the Session, and is never stored", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    expect(fake.stored.grants).toEqual([]);
    await consent.endSession(A.id);
    expect((await consent.view()).grants).toEqual([]);
  });

  it("grants nothing on a Blocked site", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.block("qbf.test");
    await consent.allowInteract("qbf.test", "session", [A.id]);
    expect((await consent.view()).grants).toEqual([]);
  });

  it("gives no Interact consent when the user allows Read alone", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.allowRead("qbf.test");
    expect((await consent.view()).grants).toEqual([{ site: "qbf.test", level: "read" }]);
  });

  // The popup offers "this session" only while a Session is left, so it must hear of each one that ends.
  it.each([
    ["one Session ends", () => consent.endSession(A.id)],
    ["every Session ends", () => consent.endAllSessions()],
  ])("tells an open popup that a Read request has no Session left when %s", async (_, end) => {
    const shown: ConsentView[] = [];
    consent = new Consent((view) => shown.push(view));
    await consent.request("qbf.test", "read", A);
    await end();
    expect(shown.at(-1)?.pending).toEqual([{ site: "qbf.test", level: "read", apps: ["Test App"], sessions: [] }]);
  });
});

it("replaces a Site's This session grants with an Always grant", async () => {
  await consent.request("qbf.test", "interact", A);
  await consent.allowInteract("qbf.test", "session", [A.id]);
  await consent.request("qbf.test", "interact", B);
  await consent.allowInteract("qbf.test", "always");
  expect(await interactGrants()).toEqual([{ site: "qbf.test", level: "interact" }]);
});

describe("revoking Interact grants", () => {
  beforeEach(async () => {
    await consent.request("qbf.test", "interact", C);
    await consent.allowInteract("qbf.test", "always");
    await consent.request("qbf.test", "interact", A);
    await consent.request("qbf.test", "interact", B);
    await consent.allowInteract("qbf.test", "session", [A.id, B.id]);
    await consent.request("qbf.test", "read", C);
    await consent.allowRead("qbf.test");
  });

  it("revokes one Session's grant, leaving the others", async () => {
    await consent.revoke("qbf.test", "interact", A.id);
    expect((await interactGrants()).map((g) => g.session?.id)).toEqual([undefined, B.id]);
  });

  it("revokes the Always grant alone, leaving This session grants and Read", async () => {
    await consent.revoke("qbf.test", "interact");
    expect((await interactGrants()).map((g) => g.session?.id)).toEqual([A.id, B.id]);
    expect((await consent.view()).grants.some((g) => g.level === "read")).toBe(true);
  });

  it("revokes every grant for the Site when Read is revoked, as Interact implies Read", async () => {
    await consent.revoke("qbf.test");
    expect((await consent.view()).grants).toEqual([]);
  });
});

describe("what a waiting step learns of its request", () => {
  /** A's request, and the answer it has had so far. */
  async function asked(site = "qbf.test", level: "read" | "interact" = "read", session = A) {
    const request = await consent.request(site, level, session);
    const seen: { answer?: string } = {};
    void request!.answer.then((answer) => (seen.answer = answer));
    return seen;
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  it.each<[string, "read" | "interact", () => Promise<unknown>]>([
    ["Allow Read", "read", () => consent.allowRead("qbf.test")],
    ["Allow Interact this session, from a Read request", "read", () => consent.allowInteract("qbf.test", "session", [A.id])],
    ["Allow Interact this session", "interact", () => consent.allowInteract("qbf.test", "session", [A.id])],
    ["Allow Interact always", "interact", () => consent.allowInteract("qbf.test", "always")],
    ["Read any site", "read", () => consent.setReadAnySite("until-firefox-closes")],
    ["Block, which the policy then refuses", "read", () => consent.block("qbf.test")],
  ])("learns to ask the policy again after %s", async (_, level, press) => {
    const seen = await asked("qbf.test", level);
    await settled();
    expect(seen.answer).toBeUndefined();
    await press();
    await settled();
    expect(seen.answer).toBe("changed");
  });

  it("learns of a No, at the level it asked for", async () => {
    const read = await asked("qbf.test", "read");
    const interact = await asked("qbf.test", "interact");
    await consent.deny("qbf.test", "interact");
    await settled();
    expect(interact.answer).toBe("denied");
    expect(read.answer).toBeUndefined();
    await consent.deny("qbf.test");
    await settled();
    expect(read.answer).toBe("denied");
  });

  it("hears only what covers its own Session", async () => {
    const mine = await asked("qbf.test", "interact", A);
    const other = await asked("qbf.test", "interact", C);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    await consent.allowRead("other.test");
    await settled();
    expect(mine.answer).toBe("changed");
    expect(other.answer).toBeUndefined();
  });

  it.each<[string, () => Promise<unknown>]>([
    ["its Session ends", () => consent.endSession(A.id)],
    ["the link is lost", () => consent.endAllSessions()],
    ["the user presses Stop", async () => consent.endSteps()],
  ])("is over once %s", async (_, end) => {
    const read = await asked("qbf.test", "read");
    const interact = await asked("qbf.test", "interact");
    await end();
    await settled();
    expect([read.answer, interact.answer]).toEqual(["over", "over"]);
  });

  it("keeps a request whose wait is over for the user to answer, and a later step waits on it afresh", async () => {
    await asked();
    consent.endSteps();
    expect((await consent.view()).pending).toHaveLength(1);
    const again = await asked();
    await settled();
    expect(again.answer).toBeUndefined();
    await consent.allowRead("qbf.test");
    await settled();
    expect(again.answer).toBe("changed");
  });
});

describe("whether steps wait for the user", () => {
  it("is on until the user turns it off, and lasts across restarts", async () => {
    expect((await consent.view()).waits).toBe(true);
    await consent.setWaits(false);
    expect((await consent.view()).waits).toBe(false);
    expect((await new Consent(() => {}).view()).waits).toBe(false);
    await consent.setWaits(true);
    expect((await new Consent(() => {}).view()).waits).toBe(true);
  });
});

describe("the Interaction switch (ADR 0015)", () => {
  it("is on until the user turns it off, and stays off across restarts until they turn it on", async () => {
    expect((await consent.view()).interaction).toBe(true);
    expect((await consent.state()).interactionOff).toBe(false);
    await consent.setInteraction(false);
    const restarted = new Consent(() => {});
    expect((await restarted.view()).interaction).toBe(false);
    expect((await restarted.state()).interactionOff).toBe(true);
    await restarted.setInteraction(true);
    expect((await new Consent(() => {}).view()).interaction).toBe(true);
  });

  it("keeps every Interact grant for when it is on again", async () => {
    await consent.request("qbf.test", "interact", A);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    await consent.allowInteract("other.test", "always");
    const before = await interactGrants();
    await consent.setInteraction(false);
    expect(await interactGrants()).toEqual(before);
    // A This session grant still ends with its Session.
    await consent.endSession(A.id);
    await consent.setInteraction(true);
    expect(await interactGrants()).toEqual([{ site: "other.test", level: "interact" }]);
  });

  it("drops the Interact requests for good, telling the steps that wait on them, and keeps the Read requests", async () => {
    const interact = await consent.request("qbf.test", "interact", A);
    await consent.request("qbf.test", "read", A);
    await consent.setInteraction(false);
    expect(await interact!.answer).toBe("changed");
    const readRequest = [{ site: "qbf.test", level: "read", apps: ["Test App"], sessions: [A] }];
    expect((await consent.view()).pending).toEqual(readRequest);
    expect(fake.badge.text).toBe("1");
    await consent.setInteraction(true);
    expect((await consent.view()).pending).toEqual(readRequest);
  });

  it("asks for no Interact consent while off, even for a step refused just before, but still for Read", async () => {
    await consent.setInteraction(false);
    expect(await consent.request("qbf.test", "interact", A)).toBeUndefined();
    expect(fake.badge.text).toBe("");
    expect(await consent.request("qbf.test", "read", A)).toBeDefined();
    expect(fake.badge.text).toBe("1");
  });

  it("grants nothing when a popup shown before still sends Allow Interact, and leaves the Read request to answer", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.setInteraction(false);
    await consent.allowInteract("qbf.test", "session", [A.id]);
    await consent.allowInteract("qbf.test", "always");
    const view = await consent.view();
    expect(view.grants).toEqual([]);
    expect(view.pending).toHaveLength(1);
  });

  it("shows in the toolbar button's tooltip, never on the badge", async () => {
    await consent.setInteraction(false);
    expect(fake.badge).toEqual({ text: "", title: "QuickBrownFox: interaction is off. Agents can't act on any site" });
    await consent.setReadAnySite("always");
    expect(fake.badge).toEqual({ text: "ANY", title: "QuickBrownFox: agents may read any site. Interaction is off, so they can't act on any" });
    await consent.setInteraction(true);
    expect(fake.badge).toEqual({ text: "ANY", title: "QuickBrownFox: agents may read any site" });
    await consent.setReadAnySite("off");
    expect(fake.badge).toEqual({ text: "", title: null });
  });
});

describe("Read-only sites (ADR 0015)", () => {
  const readOnly = async (c = consent) => (await c.view()).readOnly;

  it("reads what the user typed as a Site, or says why it has none, and lasts across restarts until lifted", async () => {
    expect(await consent.makeTypedReadOnly("https://www.qbf.test/a?b=1")).toEqual({ ok: true, site: "qbf.test" });
    expect(await consent.makeTypedReadOnly("qbf.test")).toEqual({ ok: true, site: "qbf.test" });
    expect(await consent.makeTypedReadOnly(" ")).toEqual({ ok: false, reason: "Type a site to make read-only, such as example.com." });
    expect(await consent.makeTypedReadOnly("about:config")).toMatchObject({ ok: false });
    const restarted = new Consent(() => {});
    expect(await readOnly(restarted)).toEqual(["qbf.test"]);
    expect((await restarted.state()).readOnly).toEqual(["qbf.test"]);
    await restarted.liftReadOnly("qbf.test");
    expect(await readOnly(new Consent(() => {}))).toEqual([]);
  });

  it("gives no Read consent, and keeps the Site's grants for when it is lifted", async () => {
    await consent.allowInteract("qbf.test", "always");
    const before = (await consent.view()).grants;
    await consent.makeReadOnly("qbf.test");
    await consent.makeReadOnly("other.test");
    expect((await consent.view()).grants).toEqual(before);
    await consent.liftReadOnly("qbf.test");
    expect((await consent.view()).grants).toEqual(before);
    expect(await readOnly()).toEqual(["other.test"]);
  });

  it("stays read-only through a time as a Blocked site", async () => {
    await consent.makeReadOnly("qbf.test");
    await consent.block("qbf.test");
    expect(await readOnly()).toEqual(["qbf.test"]);
    await consent.unblock("qbf.test");
    expect((await consent.state()).readOnly).toEqual(["qbf.test"]);
  });

  it("drops the Site's Interact request for good, and leaves its Read request and other Sites' requests", async () => {
    const interact = await consent.request("qbf.test", "interact", A);
    await consent.request("qbf.test", "read", A);
    await consent.request("other.test", "interact", A);
    await consent.makeReadOnly("qbf.test");
    expect(await interact!.answer).toBe("changed");
    const left = async () => (await consent.view()).pending.map(({ site, level }) => `${level} ${site}`);
    expect(await left()).toEqual(["read qbf.test", "interact other.test"]);
    await consent.liftReadOnly("qbf.test");
    expect(await left()).toEqual(["read qbf.test", "interact other.test"]);
  });

  it("has steps that wait for another Site ask again: theirs may be a frame on one of its pages", async () => {
    const frame = await consent.request("pay.test", "interact", A);
    await consent.makeReadOnly("qbf.test");
    expect(await frame!.answer).toBe("changed");
  });

  it("asks for no Interact consent there, even for a step refused just before, but still for Read, and elsewhere", async () => {
    await consent.makeReadOnly("qbf.test");
    expect(await consent.request("qbf.test", "interact", A)).toBeUndefined();
    expect(fake.badge.text).toBe("");
    expect(await consent.request("qbf.test", "read", A)).toBeDefined();
    expect(await consent.request("other.test", "interact", A)).toBeDefined();
  });

  it("grants nothing when a popup shown before still sends Allow Interact, and leaves the Read request to answer", async () => {
    await consent.request("qbf.test", "read", A);
    await consent.makeReadOnly("qbf.test");
    await consent.allowInteract("qbf.test", "session", [A.id]);
    await consent.allowInteract("qbf.test", "always");
    const view = await consent.view();
    expect(view.grants).toEqual([]);
    expect(view.pending).toHaveLength(1);
  });
});
