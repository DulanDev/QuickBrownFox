/**
 * The extension's policy: what an agent may do, decided from plain facts.
 * It makes no WebExtension calls, so every rule can be tested on its own.
 *
 * The caller gathers the facts (the tab's URL and group, the Session's agent
 * tab group) and acts only on an `allow`.
 */
import { ErrorCodes } from "@quickbrownfox/protocol";
import { getDomain } from "tldts";

/** A consent the user gave. Interact consent comes in a later phase. */
export interface Grant {
  /** The Site, as `siteOf` gives it. */
  site: string;
  level: "read";
}

/** What the user has decided, as the policy needs it. */
export interface PolicyState {
  grants: readonly Grant[];
}

/** A tab as the policy sees it. */
export interface TabFacts {
  url: string;
  /** The tab group it is in, if any. */
  groupId?: number;
}

/** The Session that asks, as the policy sees it. */
export interface SessionFacts {
  /** The Session's agent tab group, if it has one yet. */
  groupId?: number;
}

export type PolicyRequest =
  /** Load `url` in an agent tab: `tab` is the tab it will load in, if one exists already. */
  | { action: "navigate"; session: SessionFacts; url: string; tab?: TabFacts }
  /** Go back, forward or reload: acting on the tab. */
  | { action: "act"; session: SessionFacts; tab: TabFacts }
  /** Read the page's content: its text, for now. */
  | { action: "read"; session: SessionFacts; tab: TabFacts };

export type Decision =
  | { allow: true }
  /** `site` is set when the user could allow it: on a NO_CONSENT refusal. */
  | { allow: false; code: string; message: string; site?: string };

const ALLOW: Decision = { allow: true };

/**
 * Hosts where Firefox itself forbids extensions to act (its
 * `extensions.webextensions.restrictedDomains`): the add-ons store and
 * Mozilla's account pages. QuickBrownFox never opens or acts on them.
 */
const PROTECTED_HOSTS = new Set([
  "accounts-static.cdn.mozilla.net",
  "accounts.firefox.com",
  "addons.cdn.mozilla.net",
  "addons.mozilla.org",
  "api.accounts.firefox.com",
  "content.cdn.mozilla.net",
  "discovery.addons.mozilla.org",
  "install.mozilla.org",
  "oauth.accounts.firefox.com",
  "profile.accounts.firefox.com",
  "support.mozilla.org",
  "sync.services.mozilla.com",
]);

/**
 * The Site of a URL: its registrable domain, which covers all its subdomains,
 * as the Public Suffix List defines it (so `bbc.co.uk` and `alice.github.io`
 * are Sites). A host with no registrable domain (an IP address, `localhost`)
 * is its own Site. A page that is not http(s) is on no Site.
 */
export function siteOf(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  const host = parsed.hostname.replace(/\.$/, "").toLowerCase();
  if (host === "") return undefined;
  return getDomain(host, { allowPrivateDomains: true }) ?? host;
}

export function decide(state: PolicyState, request: PolicyRequest): Decision {
  switch (request.action) {
    case "navigate": {
      const refusal = refuseUrl(request.url);
      if (refusal) return refusal;
      if (request.tab) return requireAgentTab(request.session, request.tab);
      return ALLOW;
    }
    case "act":
      return requireAgentTab(request.session, request.tab);
    case "read":
      return requireConsent(state, request.tab.url, "read");
  }
}

/** Reading needs the user's Read consent for the page's Site. */
function requireConsent(state: PolicyState, url: string, level: Grant["level"]): Decision {
  const site = siteOf(url);
  if (site === undefined) {
    return refuse(ErrorCodes.refused, "refused: QuickBrownFox reads only http and https pages.");
  }
  const refusal = refuseUrl(url);
  if (refusal) return refusal;
  if (state.grants.some((g) => g.site === site && g.level === level)) return ALLOW;
  return {
    allow: false,
    code: ErrorCodes.noConsent,
    site,
    message:
      `no Read consent for ${site}. Ask the user to allow it: they click the QuickBrownFox button ` +
      `in the Firefox toolbar and choose Allow Read for ${site}. Then try again.`,
  };
}

/** A refusal if QuickBrownFox never opens `url`. */
function refuseUrl(url: string): Decision | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return refuse(ErrorCodes.refused, `"${url}" is not a valid URL.`);
  }
  switch (parsed.protocol) {
    case "http:":
    case "https:":
      break;
    case "about:":
      return refuse(ErrorCodes.refused, "refused: QuickBrownFox never opens about: pages.");
    case "moz-extension:":
      return refuse(ErrorCodes.refused, "refused: QuickBrownFox never opens extension pages.");
    default:
      return refuse(ErrorCodes.refused, `refused: QuickBrownFox opens only http and https pages, not ${parsed.protocol} ones.`);
  }
  if (PROTECTED_HOSTS.has(parsed.hostname.replace(/\.$/, "").toLowerCase())) {
    return refuse(
      ErrorCodes.refused,
      `refused: QuickBrownFox never opens ${parsed.hostname}. Firefox protects the add-ons store and Mozilla's account pages.`,
    );
  }
  return undefined;
}

/** Agents act only in their own Session's agent tabs (ADR 0002). */
function requireAgentTab(session: SessionFacts, tab: TabFacts): Decision {
  if (session.groupId !== undefined && tab.groupId === session.groupId) return ALLOW;
  return refuse(
    ErrorCodes.notAgentTab,
    "this tab is not one of this Session's agent tabs, so QuickBrownFox will not act on it. Run `goto <url>` to open an agent tab.",
  );
}

function refuse(code: string, message: string): Decision {
  return { allow: false, code, message };
}
