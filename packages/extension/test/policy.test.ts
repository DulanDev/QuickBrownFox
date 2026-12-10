import { describe, expect, it } from "vitest";
import { decide as decideWith, siteOf, type PolicyRequest, type PolicyState } from "../src/policy.ts";

const noGrants: PolicyState = { grants: [] };
const decide = (request: PolicyRequest) => decideWith(noGrants, request);
const readGrant = (...sites: string[]): PolicyState => ({ grants: sites.map((site) => ({ site, level: "read" })) });

const agentSession = { groupId: 7 };
const agentTab = { url: "https://example.com/", groupId: 7 };

const navigate = (url: string, extra: Partial<Extract<PolicyRequest, { action: "navigate" }>> = {}) =>
  decide({ action: "navigate", session: agentSession, url, ...extra });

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

  it("allows a subdomain of a protected host's parent that is not itself protected", () => {
    expect(navigate("https://blog.mozilla.org/")).toEqual({ allow: true });
  });

  it("refuses something that is not a URL", () => {
    expect(navigate("not a url")).toMatchObject({ allow: false, code: "REFUSED" });
  });

  it("allows loading in the Session's own agent tab", () => {
    expect(navigate("https://example.org/", { tab: agentTab })).toEqual({ allow: true });
  });

  it("refuses loading in a tab outside the Session's agent tab group", () => {
    expect(navigate("https://example.org/", { tab: { url: "https://example.com/" } })).toMatchObject({
      allow: false,
      code: "NOT_AGENT_TAB",
    });
    expect(navigate("https://example.org/", { tab: { url: "https://example.com/", groupId: 8 } })).toMatchObject({
      allow: false,
      code: "NOT_AGENT_TAB",
    });
  });
});

describe("act", () => {
  it("allows the Session's own agent tab", () => {
    expect(decide({ action: "act", session: agentSession, tab: agentTab })).toEqual({ allow: true });
  });

  it("refuses another Session's agent tab, and any tab when the Session has no group", () => {
    expect(decide({ action: "act", session: { groupId: 8 }, tab: agentTab })).toMatchObject({ code: "NOT_AGENT_TAB" });
    expect(decide({ action: "act", session: {}, tab: { url: "https://example.com/" } })).toMatchObject({
      code: "NOT_AGENT_TAB",
    });
  });
});

describe("siteOf", () => {
  it.each([
    ["https://example.com/", "example.com"],
    ["https://www.example.com/a", "example.com"],
    ["http://a.b.example.com:8080/", "example.com"],
    ["https://WWW.Example.COM./", "example.com"],
    ["https://news.bbc.co.uk/", "bbc.co.uk"],
    ["https://alice.github.io/repo", "alice.github.io"],
    ["https://gist.github.com/", "github.com"],
    ["http://127.0.0.1:3000/", "127.0.0.1"],
    ["http://[::1]:3000/", "[::1]"],
    ["http://localhost:3000/", "localhost"],
    ["http://www.qbf.test/", "qbf.test"],
  ])("%s is on %s", (url, site) => {
    expect(siteOf(url)).toBe(site);
  });

  it.each(["about:blank", "moz-extension://abc/popup.html", "file:///etc/hosts", "not a url"])(
    "%s is on no Site",
    (url) => {
      expect(siteOf(url)).toBeUndefined();
    },
  );
});

describe("read", () => {
  const read = (state: PolicyState, url: string, groupId?: number) =>
    decideWith(state, { action: "read", session: agentSession, tab: { url, ...(groupId ? { groupId } : {}) } });

  it("refuses a Site without Read consent, naming the Site", () => {
    const decision = read(noGrants, "https://www.example.com/page");
    expect(decision).toMatchObject({ allow: false, code: "NO_CONSENT", site: "example.com" });
    expect(decision.allow || decision.message).toMatch(/example\.com/);
    expect(decision.allow || decision.message).toMatch(/Allow Read/);
  });

  it.each(["https://example.com/", "https://www.example.com/", "https://a.b.example.com/x"])(
    "consent for example.com covers %s",
    (url) => {
      expect(read(readGrant("example.com"), url)).toEqual({ allow: true });
    },
  );

  it.each(["https://example.org/", "https://notexample.com/", "https://example.com.evil.net/"])(
    "consent for example.com does not cover %s",
    (url) => {
      expect(read(readGrant("example.com"), url)).toMatchObject({ allow: false, code: "NO_CONSENT" });
    },
  );

  it("treats each registrable domain under a public suffix as its own Site", () => {
    expect(read(readGrant("bbc.co.uk"), "https://www.bbc.co.uk/")).toEqual({ allow: true });
    expect(read(readGrant("bbc.co.uk"), "https://itv.co.uk/")).toMatchObject({ code: "NO_CONSENT", site: "itv.co.uk" });
    expect(read(readGrant("alice.github.io"), "https://bob.github.io/")).toMatchObject({
      code: "NO_CONSENT",
      site: "bob.github.io",
    });
  });

  it("never treats a grant for a public suffix as covering the Sites under it", () => {
    expect(read(readGrant("co.uk"), "https://bbc.co.uk/")).toMatchObject({ code: "NO_CONSENT" });
    expect(read(readGrant("github.io"), "https://alice.github.io/")).toMatchObject({ code: "NO_CONSENT" });
  });

  it("needs consent in the Session's own agent tabs too", () => {
    expect(read(noGrants, "https://example.com/", 7)).toMatchObject({ code: "NO_CONSENT" });
    expect(read(readGrant("example.com"), "https://example.com/", 7)).toEqual({ allow: true });
  });

  it("refuses pages that are on no Site, and protected pages, whatever the grants", () => {
    expect(read(readGrant("example.com"), "about:blank")).toMatchObject({ code: "REFUSED" });
    expect(read(readGrant("example.com"), "moz-extension://abc/popup.html")).toMatchObject({ code: "REFUSED" });
    expect(read(readGrant("mozilla.org"), "https://addons.mozilla.org/")).toMatchObject({ code: "REFUSED" });
  });
});
