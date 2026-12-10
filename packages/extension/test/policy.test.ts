import { describe, expect, it } from "vitest";
import { decide, type PolicyState } from "../src/policy.ts";

const noGrants: PolicyState = { grants: [] };
const readGrant = (...sites: string[]): PolicyState => ({ grants: sites.map((site) => ({ site, level: "read" })) });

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
