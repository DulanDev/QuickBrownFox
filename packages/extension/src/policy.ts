/**
 * The extension's policy: what an agent may do, decided from plain facts.
 * It makes no WebExtension calls, so every rule can be tested on its own.
 *
 * The caller gathers the facts (the tab's URL and group, the Session's agent
 * tab group) and acts only on an `allow`.
 */
import { ErrorCodes, STOPPED_MESSAGE } from "@quickbrownfox/protocol";
import { getDomain, parse } from "tldts";

/** A Session, as a "This session" grant or a consent request names it. */
export interface SessionOwner {
  /** The Session's id. */
  id: string;
  /** Its App's name. */
  app: string;
}

/** A consent the user gave for a Site, as `siteOf` gives it. */
export type Grant =
  | { site: string; level: "read" }
  /**
   * Interact consent, which implies Read consent. Given "Always" it has no
   * `session`; given "This session" it covers only that Session, and ends with it.
   */
  | { site: string; level: "interact"; session?: SessionOwner };

/** A consent level: Interact implies Read. */
export type ConsentLevel = Grant["level"];

/** What the user has decided, as the policy needs it. */
export interface PolicyState {
  grants: readonly Grant[];
  /** The Blocked sites, as `siteOf` gives them. */
  blocked: readonly string[];
  /** Read any site (ADR 0005): Read consent for every Site that is not Blocked. Off if unset. */
  readAnySite?: boolean;
  /** The user pressed Stop and has not pressed Resume: every request is refused. Off if unset. */
  stopped?: boolean;
  /** The user turned Interaction off (ADR 0015): no Interact consent counts, and none is asked for. On if unset. */
  interactionOff?: boolean;
  /** The Read-only sites (ADR 0015), as `siteOf` gives them: no Interact consent counts there, and none is asked for. None if unset. */
  readOnly?: readonly string[];
  /** The user turned on `eval` in the popup, past its warning. Off if unset. */
  evalOn?: boolean;
}

/** A tab as the policy sees it. */
export interface TabFacts {
  /** The tab's id, which `SessionFacts.agentTabIds` names. */
  id?: number;
  url: string;
  /** The tab group it is in, if any. */
  groupId?: number;
}

/** The Session that asks, as the policy sees it. */
export interface SessionFacts {
  /** The Session's agent tab group, if it has one yet. */
  groupId?: number;
  /** The Session's id, which "This session" grants name. */
  id?: string;
  /**
   * Every tab that has been in the Session's agent tab group and is still
   * open. One of them no longer in the group was taken over by the user.
   */
  agentTabIds?: readonly number[];
  /**
   * Tabs in popup windows that the Session's agent tabs opened, such as a
   * sign-in popup. A popup window's tab cannot join a group, so these are its agent tabs too.
   */
  popupTabIds?: readonly number[];
}

export type PolicyRequest =
  /** Load `url` in an agent tab. */
  | { action: "navigate"; url: string }
  /** Go back, forward or reload: acting on the tab. */
  | { action: "act"; session: SessionFacts; tab: TabFacts }
  /** Close a tab. Leaving a page is not acting on it, so only the agent-tab rule applies. */
  | { action: "close"; session: SessionFacts; tab: TabFacts }
  /** Read a tab's URL and title. */
  | { action: "read-tab-info"; session: SessionFacts; tab: TabFacts }
  /**
   * Read the page's content: its text, its Snapshot, what a target names.
   * `session` lets a "This session" Interact grant count as Read consent.
   */
  | { action: "read"; session?: SessionFacts; tab: TabFacts }
  /**
   * Read the content of a frame in the tab's page. `frame.url` is the URL its
   * content belongs to (its parent's, for an `about:blank` frame). The top
   * page's consent never covers a frame from another Site (ADR 0006).
   */
  | { action: "read-frame"; session?: SessionFacts; tab: TabFacts; frame: { url: string } }
  /** Act on the page's content (click, type, fill): only in the Session's agent tabs, under Interact consent. */
  | { action: "interact"; session: SessionFacts; tab: TabFacts }
  /** Act on the content of a frame in the page, which needs its own Site's Interact consent (ADR 0006). */
  | { action: "interact-frame"; session: SessionFacts; tab: TabFacts; frame: { url: string } }
  /** Download `url` from an agent tab: under Interact consent for the URL's own Site, whatever page the tab shows. */
  | { action: "download"; session: SessionFacts; tab: TabFacts; url: string }
  /** Run a script in the page (`eval`): only while the user has it on, then as `interact`. */
  | { action: "eval"; session: SessionFacts; tab: TabFacts };

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export type Decision =
  | { allow: true }
  /**
   * `site` is set when the refusal is about the page's Site: NO_CONSENT, which
   * the user could allow, and BLOCKED and READ_ONLY, which they have ruled out. A NO_CONSENT
   * refusal also says which `level` of consent the user could allow.
   */
  | { allow: false; code: ErrorCode; message: string; site?: string; level?: ConsentLevel };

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
  const host = hostOf(parsed);
  if (host === "") return undefined;
  return getDomain(host, { allowPrivateDomains: true }) ?? host;
}

/**
 * The Site the user means by what they typed: a URL, or a bare host with or
 * without a port. Input with no Site (blank, an `about:` page, a public
 * suffix such as `co.uk`) gives a message saying why instead. `purpose` is
 * what the field is for, as the message for a blank one says it.
 */
export function siteOfInput(input: string, purpose: "block" | "make read-only"): { site: string } | { error: string } {
  const typed = input.trim();
  if (typed === "") return { error: `Type a site to ${purpose}, such as example.com.` };
  // A scheme with "//" is a URL. Any other "word:" start is one too (about:, data:), unless it is a host and port.
  const isUrl = /^[a-z][a-z\d+.-]*:\/\//i.test(typed) || /^[a-z][a-z\d+.-]*:(?!\d+(\/|$))/i.test(typed);
  const site = siteOf(isUrl ? typed : `http://${typed}`);
  if (site === undefined || /\s/.test(typed)) return { error: `"${typed}" is not a site. Type a site such as example.com, or a web address.` };
  const parsed = parse(site, { allowPrivateDomains: true });
  if (parsed.domain === null && !parsed.isIp && (parsed.isIcann || parsed.isPrivate)) {
    return { error: `${site} is shared by many sites. Type one site under it, such as example.${site}.` };
  }
  return { site };
}

/** The host name without a trailing dot, in lower case. */
function hostOf(url: URL): string {
  return url.hostname.replace(/\.$/, "").toLowerCase();
}

export function decide(state: PolicyState, request: PolicyRequest): Decision {
  // Stop comes before every other rule: while stopped, nothing is allowed.
  if (state.stopped === true) return refuse(ErrorCodes.stopped, STOPPED_MESSAGE);
  switch (request.action) {
    case "navigate":
      return refusePage(state, request.url) ?? ALLOW;
    case "act": {
      const notAgent = requireAgentTab(request.session, request.tab);
      if (!notAgent.allow) return notAgent;
      // A redirect or a script may have taken the agent tab somewhere QuickBrownFox never acts.
      if (request.tab.url === "about:blank") return ALLOW;
      return refusePage(state, request.tab.url) ?? ALLOW;
    }
    case "close":
      return requireAgentTab(request.session, request.tab);
    case "read-tab-info":
      // An agent tab's URL and title are the agent's own, unless the user has since blocked its Site;
      // another tab's need Read consent.
      if (requireAgentTab(request.session, request.tab).allow) {
        return request.tab.url === "about:blank" ? ALLOW : (refuseBlocked(state, request.tab.url) ?? ALLOW);
      }
      return requireConsent(state, "read", request.session, request.tab.url);
    case "read":
      return requireConsent(state, "read", request.session, request.tab.url);
    case "read-frame": {
      const top = requireConsent(state, "read", request.session, request.tab.url);
      if (!top.allow) return top;
      return requireConsent(state, "read", request.session, request.frame.url, "frame");
    }
    case "interact":
    case "interact-frame": {
      const notAgent = requireAgentTab(request.session, request.tab);
      if (!notAgent.allow) return notAgent;
      const top = requireConsent(state, "interact", request.session, request.tab.url);
      if (!top.allow || request.action === "interact") return top;
      return requireConsent(state, "interact", request.session, request.frame.url, "frame");
    }
    case "download": {
      const notAgent = requireAgentTab(request.session, request.tab);
      if (!notAgent.allow) return notAgent;
      return requireConsent(state, "interact", request.session, request.url);
    }
    case "eval":
      // Before consent: a call that can't run must not ask the user for any.
      if (state.evalOn !== true) return refuse(ErrorCodes.evalOff, EVAL_OFF_MESSAGE);
      return decide(state, { action: "interact", session: request.session, tab: request.tab });
  }
}

/** How `eval` fails while it is off: the agent can't turn it on, only the user can. */
export const EVAL_OFF_MESSAGE =
  "eval is off. Ask the user to turn on eval in the QuickBrownFox popup (they click the QuickBrownFox button " +
  "in the Firefox toolbar), if they want this agent to run scripts in pages. Until then, use the other commands.";

/** How a step that acts fails while Interaction is off. */
export const INTERACTION_OFF_MESSAGE =
  "interaction is off: the user lets no agent act on any page. Reading, goto, back, forward and reload still work. " +
  "Only the user can turn it on, in the QuickBrownFox popup. Tell them if you need it, and don't retry until they say so.";

/** How a step that acts fails on a Read-only site, or in a frame that shows one. */
export const readOnlyMessage = (site: string, what: "page" | "frame" = "page"): string =>
  `${site}${what === "frame" ? ", which a frame on this page shows," : ""} is read-only: the user lets no agent act on it. ` +
  "Reading, goto, back, forward and reload work as before. " +
  "Only the user can lift this, in the QuickBrownFox popup. Tell them if you need it, and don't retry until they say so.";

/**
 * Reading needs the user's Read consent for the page's (or the frame's) Site,
 * or Read any site; acting needs Interact consent, which Read any site never
 * gives, Interaction to be on, and a Site that is not read-only. An Interact grant counts as Read consent
 * too, and a "This session" grant counts only for its own Session.
 */
function requireConsent(
  state: PolicyState,
  level: ConsentLevel,
  session: SessionFacts | undefined,
  url: string,
  what: "page" | "frame" = "page",
): Decision {
  const refusal = refusePage(state, url);
  if (refusal) return refusal;
  const site = siteOf(url)!;
  // Before the grants: a refusal the user has already decided on must not ask them for consent.
  if (level === "interact") {
    // Interaction first: while it is off, lifting the Site alone would not help.
    if (state.interactionOff === true) return refuse(ErrorCodes.interactionOff, INTERACTION_OFF_MESSAGE);
    if (state.readOnly?.includes(site)) return { allow: false, code: ErrorCodes.readOnly, site, message: readOnlyMessage(site, what) };
  }
  if (level === "read" && state.readAnySite === true) return ALLOW;
  const covers = (g: Grant) =>
    g.site === site &&
    (g.level === "interact" ? g.session === undefined || (session?.id !== undefined && g.session.id === session.id) : level === "read");
  if (state.grants.some(covers)) return ALLOW;
  const name = levelName(level);
  return {
    allow: false,
    code: ErrorCodes.noConsent,
    site,
    level,
    message:
      `no ${name} consent for ${site}${what === "frame" ? ", which a frame on this page shows" : ""}. ` +
      `Ask the user to allow it: they click the QuickBrownFox button ` +
      `in the Firefox toolbar and choose Allow ${name} for ${site}. Then try again.`,
  };
}

/** A consent level, as messages name it. */
export const levelName = (level: ConsentLevel): string => (level === "read" ? "Read" : "Interact");

/** A refusal if QuickBrownFox never opens `url`, or the user has blocked its Site. */
function refusePage(state: PolicyState, url: string): Decision | undefined {
  return refuseUrl(url) ?? refuseBlocked(state, url);
}

/** A refusal if the user has blocked the Site of `url`. Checked before consent, so it never asks for any. */
function refuseBlocked(state: PolicyState, url: string): Decision | undefined {
  const site = siteOf(url);
  if (site === undefined || !state.blocked.includes(site)) return undefined;
  return {
    allow: false,
    code: ErrorCodes.blocked,
    site,
    message: `${site} is blocked by the user. QuickBrownFox never reads, opens or acts on it.`,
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
  if (PROTECTED_HOSTS.has(hostOf(parsed))) {
    return refuse(
      ErrorCodes.refused,
      `refused: QuickBrownFox never opens ${parsed.hostname}. The add-ons store and Mozilla's account pages are protected.`,
    );
  }
  return undefined;
}

/** Whether `tab` is one of the Session's agent tabs: it is in the Session's agent tab group, or a popup one of them opened. */
export function isAgentTab(session: SessionFacts, tab: TabFacts): boolean {
  if (tab.id !== undefined && session.popupTabIds?.includes(tab.id)) return true;
  return session.groupId !== undefined && tab.groupId === session.groupId;
}

/**
 * Agents act only in their own Session's agent tabs (ADR 0002). A tab the
 * user moved out of the group is theirs again at once.
 */
function requireAgentTab(session: SessionFacts, tab: TabFacts): Decision {
  if (isAgentTab(session, tab)) return ALLOW;
  if (tab.id !== undefined && session.agentTabIds?.includes(tab.id)) {
    return refuse(
      ErrorCodes.takenOver,
      "this tab was taken over by the user: they moved it out of this Session's agent tab group, so QuickBrownFox " +
        "will not act on it. It can still be read with Read consent. Run `goto <url>` to open a new agent tab.",
    );
  }
  return refuse(
    ErrorCodes.notAgentTab,
    "this tab is not one of this Session's agent tabs, so QuickBrownFox will not act on it. Run `goto <url>` to open a new agent tab.",
  );
}

function refuse(code: ErrorCode, message: string): Decision {
  return { allow: false, code, message };
}
