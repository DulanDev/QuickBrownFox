import { describe, expect, it } from "vitest";
import { decide, siteOfInput, type PolicyState } from "../src/policy.ts";

const noGrants: PolicyState = { grants: [], blocked: [] };
const readGrant = (...sites: string[]): PolicyState => ({ grants: sites.map((site) => ({ site, level: "read" })), blocked: [] });

const agentSession = { groupId: 7 };
const agentTab = (url = "https://example.com/") => ({ url, groupId: 7 });
const userTab = (url = "https://example.com/") => ({ url });

const navigate = (url: string) => decide(noGrants, { action: "navigate", url });
const read = (state: PolicyState, url: string) => decide(state, { action: "read", tab: { url } });

describe("navigate", () => {
  it.each(["https://example.com/", "http://127.0.0.1:8080/a?b#c", "HTTPS://EXAMPLE.COM"])("allows %s", (url) => {
    expect(navigate(url)).toEqual({ allow: true });
  });

  it.each([
    ["about:config", "about: pages"],
    ["about:blank", "about: pages"],
    ["ABOUT:addons", "about: pages"],
    ["moz-extension://abc/popup.html", "extension pages"],
    ["file:///etc/passwd", "only http and https"],
    ["javascript:alert(1)", "only http and https"],
    ["data:text/html,hi", "only http and https"],
    ["view-source:https://example.com/", "only http and https"],
    ["https://addons.mozilla.org/en-US/firefox/", "addons.mozilla.org"],
    ["https://ADDONS.mozilla.org./", "addons.mozilla.org"],
    ["https://accounts.firefox.com/", "accounts.firefox.com"],
  ])("refuses %s", (url, reason) => {
    const decision = navigate(url);
    expect(decision).toMatchObject({ allow: false, code: "REFUSED" });
    expect(decision.allow || decision.message).toContain(reason);
  });

  it("allows a host next to a protected one that is not itself protected", () => {
    expect(navigate("https://blog.mozilla.org/")).toEqual({ allow: true });
  });

  it("refuses something that is not a URL", () => {
    expect(navigate("not a url")).toMatchObject({ allow: false, code: "REFUSED" });
  });
});

describe("act", () => {
  const act = (session: { groupId?: number }, tab: { url: string; groupId?: number }) =>
    decide(noGrants, { action: "act", session, tab });

  it("allows the Session's own agent tab, including its blank new tab", () => {
    expect(act(agentSession, agentTab())).toEqual({ allow: true });
    expect(act(agentSession, agentTab("about:blank"))).toEqual({ allow: true });
  });

  it("refuses a user tab, another Session's agent tab, and any tab when the Session has no group", () => {
    expect(act(agentSession, userTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
    expect(act({ groupId: 8 }, agentTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
    expect(act({}, userTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
  });

  it("refuses an agent tab that ended up on a protected or internal page", () => {
    expect(act(agentSession, agentTab("https://addons.mozilla.org/"))).toMatchObject({ code: "REFUSED" });
    expect(act(agentSession, agentTab("about:config"))).toMatchObject({ code: "REFUSED" });
  });
});

describe("tabs the user took back (ADR 0002)", () => {
  // Tab 3 was one of the Session's agent tabs, until the user moved it out of the group.
  const session = { groupId: 7, id: "s-1", agentTabIds: [3, 4] };
  const takenTab = { id: 3, url: "https://example.com/" };
  const interactAlways: PolicyState = { grants: [{ site: "example.com", level: "interact" }], blocked: [] };

  it("refuses to act on a tab that left the Session's group as taken over by the user, whatever the consent", () => {
    for (const action of ["act", "close", "interact"] as const) {
      const decision = decide(interactAlways, { action, session, tab: takenTab });
      expect(decision).toMatchObject({ allow: false, code: "TAKEN_OVER" });
      expect(decision.allow || decision.message).toMatch(/^this tab was taken over by the user/);
    }
    expect(decide(interactAlways, { action: "interact-frame", session, tab: takenTab, frame: { url: "https://example.com/f" } })).toMatchObject({
      code: "TAKEN_OVER",
    });
  });

  it("still lets the agent read it as a user tab, under Read consent", () => {
    expect(decide(readGrant("example.com"), { action: "read-tab-info", session, tab: takenTab })).toEqual({ allow: true });
    expect(decide(readGrant("example.com"), { action: "read", session, tab: takenTab })).toEqual({ allow: true });
    expect(decide(noGrants, { action: "read-tab-info", session, tab: takenTab })).toMatchObject({ code: "NO_CONSENT" });
  });

  it("keeps acting on a tab still in the group, and calls a tab that never was the Session's not an agent tab", () => {
    expect(decide(interactAlways, { action: "interact", session, tab: { id: 4, url: "https://example.com/", groupId: 7 } })).toEqual({ allow: true });
    expect(decide(interactAlways, { action: "interact", session, tab: { id: 5, url: "https://example.com/" } })).toMatchObject({
      code: "NOT_AGENT_TAB",
    });
    // Another Session's agent tab is not taken over: it was never this Session's.
    expect(decide(interactAlways, { action: "interact", session: { groupId: 7, id: "s-2" }, tab: takenTab })).toMatchObject({
      code: "NOT_AGENT_TAB",
    });
  });
});

describe("popup windows that agent tabs opened", () => {
  // Tab 6 is a sign-in popup an agent tab opened: a popup window's tab cannot join a group.
  const session = { groupId: 7, id: "s-1", agentTabIds: [6], popupTabIds: [6] };
  const popupTab = { id: 6, url: "https://example.com/signin" };
  const interactAlways: PolicyState = { grants: [{ site: "example.com", level: "interact" }], blocked: [] };

  it("counts the popup's tab as one of the Session's agent tabs", () => {
    expect(decide(interactAlways, { action: "interact", session, tab: popupTab })).toEqual({ allow: true });
    expect(decide(noGrants, { action: "read-tab-info", session, tab: popupTab })).toEqual({ allow: true });
  });

  it("never for another Session", () => {
    expect(decide(interactAlways, { action: "interact", session: { groupId: 8, id: "s-2" }, tab: popupTab })).toMatchObject({
      code: "NOT_AGENT_TAB",
    });
  });
});

describe("close", () => {
  const close = (state: PolicyState, session: { groupId?: number }, tab: { url: string; groupId?: number }) =>
    decide(state, { action: "close", session, tab });

  it("allows closing the Session's own agent tab, wherever it is, even on a Blocked or protected page", () => {
    expect(close(noGrants, agentSession, agentTab())).toEqual({ allow: true });
    expect(close(noGrants, agentSession, agentTab("about:blank"))).toEqual({ allow: true });
    expect(close(noGrants, agentSession, agentTab("about:config"))).toEqual({ allow: true });
    expect(close({ grants: [], blocked: ["example.com"] }, agentSession, agentTab())).toEqual({ allow: true });
  });

  it("refuses to close a user tab or another Session's agent tab, whatever the consent", () => {
    expect(close(readGrant("example.com"), agentSession, userTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
    expect(close(noGrants, { groupId: 8 }, agentTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
    expect(close(noGrants, {}, userTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
  });
});

describe("read-tab-info", () => {
  const tabInfo = (state: PolicyState, tab: { url: string; groupId?: number }) =>
    decide(state, { action: "read-tab-info", session: agentSession, tab });

  it("allows the Session's own agent tab without consent", () => {
    expect(tabInfo(noGrants, agentTab())).toEqual({ allow: true });
    expect(tabInfo(noGrants, agentTab("about:blank"))).toEqual({ allow: true });
  });

  it("needs Read consent for any other tab", () => {
    expect(tabInfo(noGrants, userTab("https://www.example.com/"))).toMatchObject({
      code: "NO_CONSENT",
      site: "example.com",
    });
    expect(tabInfo(readGrant("example.com"), userTab("https://www.example.com/"))).toEqual({ allow: true });
    expect(tabInfo(noGrants, { url: "https://example.com/", groupId: 8 })).toMatchObject({ code: "NO_CONSENT" });
    expect(tabInfo(readGrant("example.com"), userTab("about:preferences"))).toMatchObject({ code: "REFUSED" });
  });

  // `tab list` shows a refused user tab by the Site the refusal names, and leaves out one that names none.
  it("names the Site of a user tab the user could allow, and no Site for one QuickBrownFox never reads", () => {
    expect(tabInfo(noGrants, userTab("http://a.b.example.co.uk:8080/x"))).toEqual(
      expect.objectContaining({ allow: false, code: "NO_CONSENT", site: "example.co.uk" }),
    );
    for (const url of ["about:newtab", "moz-extension://abc/popup.html", "https://addons.mozilla.org/"]) {
      const decision = tabInfo(readGrant("mozilla.org"), userTab(url));
      expect(decision).toMatchObject({ allow: false, code: "REFUSED" });
      expect(decision).not.toHaveProperty("site");
    }
  });
});

describe("read", () => {
  it("refuses a Site without Read consent, naming the Site", () => {
    const decision = read(noGrants, "https://www.example.com/page");
    expect(decision).toMatchObject({ allow: false, code: "NO_CONSENT", site: "example.com" });
    expect(decision.allow || decision.message).toMatch(/example\.com/);
    expect(decision.allow || decision.message).toMatch(/Allow Read/);
  });

  it.each([
    // A grant for a Site covers the Site and every subdomain.
    ["example.com", "https://example.com/"],
    ["example.com", "https://www.example.com/"],
    ["example.com", "http://a.b.example.com:8080/x"],
    ["example.com", "https://WWW.Example.COM./"],
    // Under a public suffix, the registrable domain is the Site.
    ["bbc.co.uk", "https://news.bbc.co.uk/"],
    ["alice.github.io", "https://alice.github.io/repo"],
    ["github.com", "https://gist.github.com/"],
    // A host with no registrable domain is its own Site.
    ["127.0.0.1", "http://127.0.0.1:3000/"],
    ["[::1]", "http://[::1]:3000/"],
    ["localhost", "http://localhost:3000/"],
    ["qbf.test", "http://www.qbf.test/"],
  ])("consent for %s covers %s", (site, url) => {
    expect(read(readGrant(site), url)).toEqual({ allow: true });
  });

  it.each([
    ["example.com", "https://example.org/", "example.org"],
    ["example.com", "https://notexample.com/", "notexample.com"],
    ["example.com", "https://example.com.evil.net/", "evil.net"],
    ["bbc.co.uk", "https://itv.co.uk/", "itv.co.uk"],
    ["alice.github.io", "https://bob.github.io/", "bob.github.io"],
    ["127.0.0.1", "http://127.0.0.2/", "127.0.0.2"],
  ])("consent for %s does not cover %s, which is on %s", (site, url, other) => {
    expect(read(readGrant(site), url)).toMatchObject({ allow: false, code: "NO_CONSENT", site: other });
  });

  it("never treats a grant for a public suffix as covering the Sites under it", () => {
    expect(read(readGrant("co.uk"), "https://bbc.co.uk/")).toMatchObject({ code: "NO_CONSENT" });
    expect(read(readGrant("github.io"), "https://alice.github.io/")).toMatchObject({ code: "NO_CONSENT" });
  });

  it("refuses pages that are on no Site, and protected pages, whatever the grants", () => {
    expect(read(readGrant("example.com"), "about:blank")).toMatchObject({ code: "REFUSED" });
    expect(read(readGrant("example.com"), "moz-extension://abc/popup.html")).toMatchObject({ code: "REFUSED" });
    expect(read(readGrant("example.com"), "file:///etc/hosts")).toMatchObject({ code: "REFUSED" });
    expect(read(readGrant("mozilla.org"), "https://addons.mozilla.org/")).toMatchObject({ code: "REFUSED" });
  });
});

describe("Blocked sites", () => {
  const blocked = (sites: string[], grants: string[] = []): PolicyState => ({
    grants: grants.map((site) => ({ site, level: "read" })),
    blocked: sites,
  });
  const isBlocked = (decision: ReturnType<typeof decide>, site: string) => {
    expect(decision).toMatchObject({ allow: false, code: "BLOCKED", site });
    expect(decision.allow || decision.message).toBe(
      `${site} is blocked by the user. QuickBrownFox never reads, opens or acts on it.`,
    );
  };

  it("refuses to navigate to a Blocked site or any of its subdomains", () => {
    isBlocked(decide(blocked(["example.com"]), { action: "navigate", url: "https://example.com/" }), "example.com");
    isBlocked(decide(blocked(["example.com"]), { action: "navigate", url: "https://mail.example.com/x" }), "example.com");
  });

  it("refuses to read a Blocked site even with a Read grant, before the consent check", () => {
    isBlocked(decide(blocked(["example.com"], ["example.com"]), { action: "read", tab: userTab("https://www.example.com/") }), "example.com");
    isBlocked(decide(blocked(["example.com"]), { action: "read", tab: userTab("https://www.example.com/") }), "example.com");
  });

  it("refuses to read a user tab's URL and title on a Blocked site", () => {
    isBlocked(
      decide(blocked(["example.com"], ["example.com"]), { action: "read-tab-info", session: agentSession, tab: userTab() }),
      "example.com",
    );
  });

  it("refuses to read or act on an agent tab that is on a Blocked site", () => {
    isBlocked(decide(blocked(["example.com"]), { action: "read-tab-info", session: agentSession, tab: agentTab() }), "example.com");
    isBlocked(decide(blocked(["example.com"]), { action: "act", session: agentSession, tab: agentTab() }), "example.com");
    expect(decide(blocked(["example.com"]), { action: "act", session: agentSession, tab: agentTab("about:blank") })).toEqual({
      allow: true,
    });
  });

  it("still refuses a user tab as not an agent tab first, so acting never reveals the block", () => {
    expect(decide(blocked(["example.com"]), { action: "act", session: agentSession, tab: userTab() })).toMatchObject({
      code: "NOT_AGENT_TAB",
    });
  });

  it.each([
    ["example.com", "https://notexample.com/"],
    ["example.com", "https://example.com.evil.net/"],
    ["alice.github.io", "https://bob.github.io/"],
  ])("blocking %s leaves %s alone", (site, url) => {
    expect(decide(blocked([site]), { action: "navigate", url })).toEqual({ allow: true });
    expect(decide(blocked([site]), { action: "read", tab: userTab(url) })).toMatchObject({ code: "NO_CONSENT" });
  });

  it("keeps refusing internal and protected pages as before", () => {
    expect(decide(blocked(["mozilla.org"]), { action: "navigate", url: "https://addons.mozilla.org/" })).toMatchObject({
      code: "REFUSED",
    });
  });
});

describe("Read any site", () => {
  const anySite = (...blocked: string[]): PolicyState => ({ grants: [], blocked, readAnySite: true });

  it("allows reading any Site without a grant", () => {
    expect(read(anySite(), "https://news.example.com/a")).toEqual({ allow: true });
    expect(read(anySite(), "http://127.0.0.1:8080/")).toEqual({ allow: true });
  });

  it("allows a user tab's URL and title on any Site", () => {
    expect(decide(anySite(), { action: "read-tab-info", session: agentSession, tab: userTab("https://example.org/") })).toEqual({
      allow: true,
    });
  });

  it("still refuses Blocked sites, without asking for consent", () => {
    const decision = read(anySite("example.com"), "https://mail.example.com/");
    expect(decision).toMatchObject({ allow: false, code: "BLOCKED", site: "example.com" });
    expect(decide(anySite("example.com"), { action: "read-tab-info", session: agentSession, tab: userTab("https://example.com/") })).toMatchObject({
      allow: false,
      code: "BLOCKED",
    });
  });

  it("still refuses pages QuickBrownFox never opens", () => {
    expect(read(anySite(), "about:config")).toMatchObject({ allow: false, code: "REFUSED" });
    expect(read(anySite(), "https://addons.mozilla.org/")).toMatchObject({ allow: false, code: "REFUSED" });
  });

  it("is off unless set: a Site without a grant still needs consent", () => {
    expect(read({ grants: [], blocked: [], readAnySite: false }, "https://example.com/")).toMatchObject({ code: "NO_CONSENT" });
    expect(read(noGrants, "https://example.com/")).toMatchObject({ code: "NO_CONSENT" });
  });
});

describe("siteOfInput: what the user types to block a Site or make it read-only", () => {
  it.each([
    ["https://mail.example.com/x?y=1", "example.com"],
    ["example.com", "example.com"],
    ["  WWW.Example.COM.  ", "example.com"],
    ["news.bbc.co.uk", "bbc.co.uk"],
    ["alice.github.io/repo", "alice.github.io"],
    ["localhost:3000", "localhost"],
    ["127.0.0.1:8080/a", "127.0.0.1"],
    ["[::1]:3000", "[::1]"],
    ["http://user:pass@a.b.example.com:8080/", "example.com"],
  ])("reduces %j to %s", (input, site) => {
    expect(siteOfInput(input, "block")).toEqual({ site });
  });

  it.each([
    ["", /Type a site to block/],
    ["   ", /Type a site to block/],
    ["about:config", /"about:config" is not a site/],
    ["moz-extension://abc/popup.html", /is not a site/],
    ["file:///etc/hosts", /is not a site/],
    ["javascript:alert(1)", /is not a site/],
    ["example com", /is not a site/],
    ["co.uk", /co\.uk is shared by many sites/],
    ["github.io", /github\.io is shared by many sites/],
    ["com", /com is shared by many sites/],
  ])("rejects %j, saying why", (input, reason) => {
    const result = siteOfInput(input, "block");
    expect(result).not.toHaveProperty("site");
    expect("error" in result && result.error).toMatch(reason);
  });

  it("says what the field is for when nothing was typed", () => {
    expect(siteOfInput(" ", "block")).toEqual({ error: "Type a site to block, such as example.com." });
    expect(siteOfInput(" ", "make read-only")).toEqual({ error: "Type a site to make read-only, such as example.com." });
  });
});

describe("read-frame: a frame needs its own Site's consent (ADR 0006)", () => {
  const TOP = "https://shop.example/checkout";
  const readFrame = (state: PolicyState, frameUrl: string, topUrl = TOP) =>
    decide(state, { action: "read-frame", tab: { url: topUrl }, frame: { url: frameUrl } });

  it("reads a frame on the top page's Site under the top page's consent, subdomains included", () => {
    expect(readFrame(readGrant("shop.example"), "https://shop.example/pay")).toEqual({ allow: true });
    expect(readFrame(readGrant("shop.example"), "https://pay.shop.example/")).toEqual({ allow: true });
  });

  it("refuses a frame from another Site without that Site's consent, naming the frame's Site", () => {
    const decision = readFrame(readGrant("shop.example"), "https://www.ads.example/banner");
    expect(decision).toMatchObject({ allow: false, code: "NO_CONSENT", site: "ads.example" });
    expect(decision.allow || decision.message).toMatch(/frame/);
    expect(decision.allow || decision.message).toMatch(/Allow Read for ads\.example/);
  });

  it("reads a frame from another Site once that Site has its own Read consent", () => {
    expect(readFrame(readGrant("shop.example", "ads.example"), "https://ads.example/")).toEqual({ allow: true });
  });

  it("refuses a frame from a Blocked site as blocked, never asking, whatever the grants", () => {
    const state: PolicyState = { grants: [{ site: "shop.example", level: "read" }, { site: "ads.example", level: "read" }], blocked: ["ads.example"] };
    expect(readFrame(state, "https://ads.example/")).toMatchObject({ allow: false, code: "BLOCKED", site: "ads.example" });
  });

  it("with Read any site, reads frames from any Site except Blocked ones", () => {
    const anySite: PolicyState = { grants: [], blocked: ["ads.example"], readAnySite: true };
    expect(readFrame(anySite, "https://widgets.example/")).toEqual({ allow: true });
    expect(readFrame(anySite, "https://ads.example/")).toMatchObject({ allow: false, code: "BLOCKED", site: "ads.example" });
  });

  it("never reads a frame of a page the agent may not read, even with the frame's Site allowed", () => {
    expect(readFrame(readGrant("ads.example"), "https://ads.example/")).toMatchObject({ allow: false, code: "NO_CONSENT", site: "shop.example" });
    expect(readFrame(readGrant("ads.example"), "https://ads.example/", "about:config")).toMatchObject({ allow: false, code: "REFUSED" });
  });

  it("refuses a frame on no Site, such as a data: frame", () => {
    expect(readFrame(readGrant("shop.example"), "data:text/html,hi")).toMatchObject({ allow: false, code: "REFUSED" });
    expect(readFrame(readGrant("shop.example"), "moz-extension://abc/page.html")).toMatchObject({ allow: false, code: "REFUSED" });
  });
});

describe("Interact consent", () => {
  const SESSION = { groupId: 7, id: "s-1" };
  const OTHER = { groupId: 9, id: "s-2" };
  const always = (site: string) => ({ site, level: "interact" as const });
  const thisSession = (site: string, id = "s-1") => ({ site, level: "interact" as const, session: { id, app: "Test App" } });
  const state = (grants: PolicyState["grants"], more: Partial<PolicyState> = {}): PolicyState => ({ grants, blocked: [], ...more });
  const interact = (s: PolicyState, url = "https://www.example.com/", session: { groupId?: number; id?: string } = SESSION) =>
    decide(s, { action: "interact", session, tab: { url, ...(session.groupId !== undefined ? { groupId: session.groupId } : {}) } });

  it("allows acting in the Session's agent tab on a Site with Interact consent, subdomains included", () => {
    expect(interact(state([always("example.com")]))).toEqual({ allow: true });
    expect(interact(state([always("example.com")]), "https://a.b.example.com/x")).toEqual({ allow: true });
  });

  it("refuses without Interact consent, naming the Site and saying to ask the user for Allow Interact", () => {
    const decision = interact(state([]));
    expect(decision).toMatchObject({ allow: false, code: "NO_CONSENT", site: "example.com", level: "interact" });
    expect(decision.allow || decision.message).toBe(
      "no Interact consent for example.com. Ask the user to allow it: they click the QuickBrownFox button " +
        "in the Firefox toolbar and choose Allow Interact for example.com. Then try again.",
    );
  });

  it("never takes Read consent for Interact consent", () => {
    expect(interact(readGrant("example.com"))).toMatchObject({ code: "NO_CONSENT", level: "interact" });
  });

  it("implies Read consent: an Interact grant lets the agent read the Site", () => {
    expect(decide(state([always("example.com")]), { action: "read", tab: userTab("https://www.example.com/") })).toEqual({ allow: true });
    expect(
      decide(state([always("example.com")]), { action: "read-tab-info", session: SESSION, tab: userTab("https://example.com/") }),
    ).toEqual({ allow: true });
  });

  it("matches a This session grant only for the Session it was given to", () => {
    const s = state([thisSession("example.com", "s-1")]);
    expect(interact(s)).toEqual({ allow: true });
    expect(interact(s, "https://example.com/", OTHER)).toMatchObject({ code: "NO_CONSENT", site: "example.com" });
  });

  it("lets a This session grant imply Read only for its own Session", () => {
    const s = state([thisSession("example.com", "s-1")]);
    expect(decide(s, { action: "read", session: SESSION, tab: userTab() })).toEqual({ allow: true });
    expect(decide(s, { action: "read", session: OTHER, tab: userTab() })).toMatchObject({ code: "NO_CONSENT", level: "read" });
    expect(decide(s, { action: "read", tab: userTab() })).toMatchObject({ code: "NO_CONSENT" });
  });

  it("lets an Always grant cover every Session", () => {
    expect(interact(state([always("example.com")]), "https://example.com/", OTHER)).toEqual({ allow: true });
  });

  it("refuses a user tab, another Session's agent tab, or a Session with no group as not an agent tab, whatever the consent", () => {
    const s = state([always("example.com")]);
    expect(decide(s, { action: "interact", session: SESSION, tab: userTab() })).toMatchObject({ code: "NOT_AGENT_TAB" });
    expect(decide(s, { action: "interact", session: SESSION, tab: { url: "https://example.com/", groupId: 9 } })).toMatchObject({
      code: "NOT_AGENT_TAB",
    });
    expect(decide(s, { action: "interact", session: { id: "s-1" }, tab: userTab() })).toMatchObject({ code: "NOT_AGENT_TAB" });
  });

  it("is never given by Read any site", () => {
    const decision = interact(state([], { readAnySite: true }));
    expect(decision).toMatchObject({ allow: false, code: "NO_CONSENT", site: "example.com", level: "interact" });
  });

  it("is never given on a Blocked site, whatever the grants, and asks for nothing", () => {
    const decision = interact(state([always("example.com"), thisSession("example.com")], { blocked: ["example.com"] }));
    expect(decision).toMatchObject({ allow: false, code: "BLOCKED", site: "example.com" });
  });

  it("refuses pages QuickBrownFox never acts on, the agent tab's blank page included", () => {
    expect(interact(state([always("mozilla.org")]), "https://addons.mozilla.org/")).toMatchObject({ code: "REFUSED" });
    expect(interact(state([always("example.com")]), "about:blank")).toMatchObject({ code: "REFUSED" });
  });

  describe("in a frame (ADR 0006)", () => {
    const TOP = "https://shop.example/checkout";
    const interactFrame = (s: PolicyState, frameUrl: string, session: { groupId?: number; id?: string } = SESSION) =>
      decide(s, { action: "interact-frame", session, tab: { url: TOP, groupId: 7 }, frame: { url: frameUrl } });

    it("acts in a same-Site frame under the top page's Interact consent", () => {
      expect(interactFrame(state([always("shop.example")]), "https://pay.shop.example/")).toEqual({ allow: true });
    });

    it("needs the frame's own Site's Interact consent for a frame from another Site", () => {
      expect(interactFrame(state([always("shop.example")]), "https://pay.example/")).toMatchObject({
        allow: false,
        code: "NO_CONSENT",
        site: "pay.example",
        level: "interact",
      });
      expect(interactFrame(state([always("shop.example"), { site: "pay.example", level: "read" }]), "https://pay.example/")).toMatchObject({
        code: "NO_CONSENT",
        site: "pay.example",
      });
      expect(interactFrame(state([always("shop.example"), always("pay.example")]), "https://pay.example/")).toEqual({ allow: true });
    });

    it("says that a frame on the page shows the Site", () => {
      const decision = interactFrame(state([always("shop.example")]), "https://pay.example/");
      expect(decision.allow || decision.message).toMatch(/^no Interact consent for pay\.example, which a frame on this page shows\./);
    });

    it("needs the top page's Interact consent too, and an agent tab", () => {
      expect(interactFrame(state([always("pay.example")]), "https://pay.example/")).toMatchObject({ code: "NO_CONSENT", site: "shop.example" });
      expect(interactFrame(state([always("shop.example"), always("pay.example")]), "https://pay.example/", OTHER)).toMatchObject({
        code: "NOT_AGENT_TAB",
      });
    });

    it("matches This session grants for the frame's Site only in their own Session", () => {
      const s = state([always("shop.example"), thisSession("pay.example", "s-1")]);
      expect(interactFrame(s, "https://pay.example/")).toEqual({ allow: true });
      expect(
        decide(s, { action: "interact-frame", session: OTHER, tab: { url: TOP, groupId: 9 }, frame: { url: "https://pay.example/" } }),
      ).toMatchObject({ code: "NO_CONSENT", site: "pay.example" });
    });

    it("never acts in a frame from a Blocked site, nor with Read any site alone", () => {
      expect(interactFrame(state([always("shop.example"), always("pay.example")], { blocked: ["pay.example"] }), "https://pay.example/")).toMatchObject({
        code: "BLOCKED",
        site: "pay.example",
      });
      expect(interactFrame(state([always("shop.example")], { readAnySite: true }), "https://pay.example/")).toMatchObject({
        code: "NO_CONSENT",
        site: "pay.example",
      });
    });
  });
});

describe("download a URL", () => {
  const SESSION = { groupId: 7, id: "s-1" };
  const interactOn = (...sites: string[]): PolicyState => ({ grants: sites.map((site) => ({ site, level: "interact" as const })), blocked: [] });
  const download = (s: PolicyState, url: string, tab = agentTab("https://page.example/")) =>
    decide(s, { action: "download", session: SESSION, tab, url });

  it("needs Interact consent for the URL's Site, not the page's", () => {
    expect(download(interactOn("files.example"), "https://cdn.files.example/report.pdf")).toEqual({ allow: true });
    expect(download(interactOn("page.example"), "https://files.example/report.pdf")).toMatchObject({
      allow: false,
      code: "NO_CONSENT",
      site: "files.example",
      level: "interact",
    });
  });

  it("never takes Read consent, or Read any site, for it", () => {
    expect(download(readGrant("files.example"), "https://files.example/a")).toMatchObject({ code: "NO_CONSENT", level: "interact" });
    expect(download({ grants: [], blocked: [], readAnySite: true }, "https://files.example/a")).toMatchObject({ code: "NO_CONSENT" });
  });

  it("works from a blank agent tab, but only from an agent tab", () => {
    expect(download(interactOn("files.example"), "https://files.example/a", agentTab("about:blank"))).toEqual({ allow: true });
    expect(download(interactOn("files.example"), "https://files.example/a", userTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
  });

  it("refuses a Blocked site, and URLs QuickBrownFox never opens", () => {
    expect(download({ ...interactOn("files.example"), blocked: ["files.example"] }, "https://files.example/a")).toMatchObject({ code: "BLOCKED" });
    expect(download(interactOn("files.example"), "file:///etc/passwd")).toMatchObject({ code: "REFUSED" });
    expect(download(interactOn("mozilla.org"), "https://addons.mozilla.org/x.xpi")).toMatchObject({ code: "REFUSED" });
  });
});

describe("Stop", () => {
  const stopped: PolicyState = { grants: [{ site: "example.com", level: "read" }, { site: "example.com", level: "interact" }], blocked: ["blocked.com"], readAnySite: true, stopped: true };
  const page = "https://example.com/";

  it.each([
    ["navigate", { action: "navigate", url: page }],
    ["act in an agent tab", { action: "act", session: agentSession, tab: agentTab() }],
    ["act in a blank agent tab", { action: "act", session: agentSession, tab: agentTab("about:blank") }],
    ["close an agent tab", { action: "close", session: agentSession, tab: agentTab() }],
    ["read an agent tab's info", { action: "read-tab-info", session: agentSession, tab: agentTab() }],
    ["read a user tab's info", { action: "read-tab-info", session: agentSession, tab: userTab() }],
    ["read a page with consent", { action: "read", tab: { url: page } }],
    ["read a frame with consent", { action: "read-frame", tab: { url: page }, frame: { url: page } }],
    ["navigate to a page it never opens", { action: "navigate", url: "about:config" }],
    ["read a Blocked site", { action: "read", tab: { url: "https://blocked.com/" } }],
    ["interact in an agent tab with Interact consent", { action: "interact", session: agentSession, tab: agentTab() }],
    ["interact in a frame with Interact consent", { action: "interact-frame", session: agentSession, tab: agentTab(), frame: { url: page } }],
    ["download a URL with Interact consent", { action: "download", session: agentSession, tab: agentTab(), url: page }],
  ] as const)("refuses to %s while stopped, with STOPPED", (_, request) => {
    const decision = decide(stopped, request);
    expect(decision).toMatchObject({ allow: false, code: "STOPPED" });
    expect(decision.allow || decision.message).toMatch(/^Stopped by the user/);
    expect(decision.allow || decision.site).toBeUndefined();
  });

  it("allows again once resumed", () => {
    expect(decide({ ...stopped, stopped: false }, { action: "read", tab: { url: page } })).toEqual({ allow: true });
  });
});

describe("eval: off until the user turns it on, then as Interact", () => {
  const interactAlways: PolicyState = { grants: [{ site: "example.com", level: "interact" }], blocked: [] };
  const evaluate = (state: PolicyState, tab = agentTab()) => decide(state, { action: "eval", session: agentSession, tab });

  it("is refused while eval is off, the default, with what to ask the user", () => {
    const decision = evaluate(interactAlways);
    expect(decision).toMatchObject({ allow: false, code: "EVAL_OFF" });
    expect(decision.allow === false && decision.message).toMatch(/Ask the user to turn on eval in the QuickBrownFox popup/);
    expect(evaluate({ ...interactAlways, evalOn: false })).toMatchObject({ code: "EVAL_OFF" });
  });

  it("is refused while eval is off before consent is asked for, so the user gets no request for it", () => {
    expect(evaluate(noGrants)).toMatchObject({ code: "EVAL_OFF" });
    expect(evaluate(noGrants)).not.toHaveProperty("site");
  });

  it("with eval on, runs in an agent tab under Interact consent", () => {
    expect(evaluate({ ...interactAlways, evalOn: true })).toEqual({ allow: true });
  });

  it("with eval on, still needs Interact consent: Read is not enough", () => {
    expect(evaluate({ ...readGrant("example.com"), evalOn: true })).toMatchObject({ code: "NO_CONSENT", site: "example.com", level: "interact" });
    expect(evaluate({ ...noGrants, readAnySite: true, evalOn: true })).toMatchObject({ code: "NO_CONSENT", level: "interact" });
  });

  it("with eval on, never runs in a user tab", () => {
    expect(evaluate({ ...interactAlways, evalOn: true }, userTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
  });

  it("is refused while stopped, and on a Blocked site", () => {
    expect(evaluate({ ...interactAlways, evalOn: true, stopped: true })).toMatchObject({ code: "STOPPED" });
    expect(evaluate({ ...interactAlways, evalOn: true, blocked: ["example.com"] })).toMatchObject({ code: "BLOCKED" });
  });
});

describe("Interaction off: nothing that needs Interact consent runs, whatever the user granted (ADR 0015)", () => {
  const page = "https://example.com/";
  const off: PolicyState = {
    grants: [
      { site: "example.com", level: "interact" },
      { site: "pay.example", level: "interact" },
    ],
    blocked: ["blocked.com"],
    evalOn: true,
    interactionOff: true,
  };
  const session = agentSession;

  it.each([
    ["interact", { action: "interact", session, tab: agentTab() }],
    ["interact in a frame", { action: "interact-frame", session, tab: agentTab(), frame: { url: "https://pay.example/" } }],
    ["download a URL", { action: "download", session, tab: agentTab(), url: page }],
    ["run a script", { action: "eval", session, tab: agentTab() }],
  ] as const)("refuses to %s despite an Always grant, naming no Site the user could allow", (_, request) => {
    expect(decide({ ...off, interactionOff: false }, request)).toEqual({ allow: true });
    const decision = decide(off, request);
    expect(decision).toMatchObject({ allow: false, code: "INTERACTION_OFF" });
    expect(decision).not.toHaveProperty("site");
    expect(decision.allow || decision.message).toMatch(/Only the user can turn it on, in the QuickBrownFox popup.*don't retry until they say so/);
  });

  it("refuses a Site without a grant the same way, so no consent is asked for", () => {
    expect(decide({ ...off, grants: [], readAnySite: true }, { action: "interact", session, tab: agentTab() })).toMatchObject({ code: "INTERACTION_OFF" });
  });

  it.each([
    ["navigate", { action: "navigate", url: page }],
    ["go back, forward or reload", { action: "act", session, tab: agentTab() }],
    ["close an agent tab", { action: "close", session, tab: agentTab() }],
    ["read a page, as an Interact grant still implies Read", { action: "read", session, tab: agentTab() }],
    ["read a frame", { action: "read-frame", session, tab: agentTab(), frame: { url: "https://pay.example/" } }],
    ["read a user tab's info", { action: "read-tab-info", session, tab: userTab() }],
  ] as const)("still lets agents %s", (_, request) => {
    expect(decide(off, request)).toEqual({ allow: true });
  });

  it("still asks for Read consent where there is none", () => {
    expect(decide({ ...off, grants: [] }, { action: "read", session, tab: agentTab() })).toMatchObject({ code: "NO_CONSENT", level: "read" });
  });

  it("leaves Stop, the agent-tab rule, Blocked sites, protected pages and eval's own setting to refuse first", () => {
    const interact = (state: PolicyState, tab: { url: string; groupId?: number }) => decide(state, { action: "interact", session, tab });
    expect(interact({ ...off, stopped: true }, agentTab())).toMatchObject({ code: "STOPPED" });
    expect(interact(off, userTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
    expect(interact(off, agentTab("https://blocked.com/"))).toMatchObject({ code: "BLOCKED" });
    expect(interact(off, agentTab("about:config"))).toMatchObject({ code: "REFUSED" });
    expect(decide({ ...off, evalOn: false }, { action: "eval", session, tab: agentTab() })).toMatchObject({ code: "EVAL_OFF" });
  });
});

describe("a Read-only site: nothing that needs Interact consent runs there, whatever the user granted (ADR 0015)", () => {
  const page = "https://www.example.com/";
  const state: PolicyState = {
    grants: [
      { site: "example.com", level: "interact" },
      { site: "pay.example", level: "interact" },
    ],
    blocked: [],
    evalOn: true,
    readOnly: ["example.com"],
  };
  const session = agentSession;
  const interact = (s: PolicyState, tab: { url: string; groupId?: number } = agentTab(page)) => decide(s, { action: "interact", session, tab });
  const inFrame = (s: PolicyState, top: string, frame: string) => decide(s, { action: "interact-frame", session, tab: agentTab(top), frame: { url: frame } });

  it.each([
    ["interact, on a subdomain too", { action: "interact", session, tab: agentTab(page) }],
    ["interact in a frame from a Site that allows it", { action: "interact-frame", session, tab: agentTab(page), frame: { url: "https://pay.example/" } }],
    ["download a URL there from another Site's page", { action: "download", session, tab: agentTab("https://pay.example/"), url: page }],
    ["run a script", { action: "eval", session, tab: agentTab(page) }],
  ] as const)("refuses to %s", (_, request) => {
    expect(decide({ ...state, readOnly: [] }, request)).toEqual({ allow: true });
    const decision = decide(state, request);
    expect(decision).toMatchObject({ allow: false, code: "READ_ONLY", site: "example.com" });
    expect(decision.allow || decision.message).toMatch(/^example\.com is read-only.*Only the user can lift this, in the QuickBrownFox popup.*don't retry until they say so/);
  });

  it("refuses it without a grant the same way, so no consent is asked for", () => {
    expect(interact({ ...state, grants: [], readAnySite: true })).toMatchObject({ code: "READ_ONLY" });
  });

  it("rules out only itself: other Sites, the page around its frame, and a download from its page", () => {
    expect(interact(state, agentTab("https://pay.example/"))).toEqual({ allow: true });
    const frame = inFrame(state, "https://pay.example/", page);
    expect(frame).toMatchObject({ code: "READ_ONLY", site: "example.com" });
    expect(frame.allow || frame.message).toMatch(/^example\.com, which a frame on this page shows, is read-only/);
    expect(decide(state, { action: "download", session, tab: agentTab(page), url: "https://pay.example/a.csv" })).toEqual({ allow: true });
  });

  it("still lets agents open, reload and read it, and gives no Read consent", () => {
    for (const request of [
      { action: "navigate", url: page },
      { action: "act", session, tab: agentTab(page) },
      { action: "read", session, tab: agentTab(page) },
    ] as const) {
      expect(decide(state, request)).toEqual({ allow: true });
    }
    expect(decide({ ...state, grants: [] }, { action: "read", session, tab: agentTab(page) })).toMatchObject({ code: "NO_CONSENT", level: "read" });
  });

  it("leaves Stop, the agent-tab rule, Blocked sites and Interaction off to refuse first", () => {
    expect(interact({ ...state, stopped: true })).toMatchObject({ code: "STOPPED" });
    expect(interact(state, userTab())).toMatchObject({ code: "NOT_AGENT_TAB" });
    expect(interact({ ...state, blocked: ["example.com"], interactionOff: true })).toMatchObject({ code: "BLOCKED" });
    expect(interact({ ...state, interactionOff: true })).toMatchObject({ code: "INTERACTION_OFF" });
  });
});
