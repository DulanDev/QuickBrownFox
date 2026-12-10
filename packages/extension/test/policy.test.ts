import { describe, expect, it } from "vitest";
import { decide, type PolicyRequest } from "../src/policy.ts";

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
