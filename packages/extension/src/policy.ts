/**
 * The extension's policy: what an agent may do, decided from plain facts.
 * It makes no WebExtension calls, so every rule can be tested on its own.
 *
 * The caller gathers the facts (the tab's URL and group, the Session's agent
 * tab group) and acts only on an `allow`.
 */
import { ErrorCodes } from "@quickbrownfox/protocol";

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
  | { action: "act"; session: SessionFacts; tab: TabFacts };

export type Decision = { allow: true } | { allow: false; code: string; message: string };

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

export function decide(request: PolicyRequest): Decision {
  switch (request.action) {
    case "navigate": {
      const refusal = refuseUrl(request.url);
      if (refusal) return refusal;
      if (request.tab) return requireAgentTab(request.session, request.tab);
      return ALLOW;
    }
    case "act":
      return requireAgentTab(request.session, request.tab);
  }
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
