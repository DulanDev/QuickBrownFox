/**
 * The user's consent: the grants they gave (kept in storage until revoked,
 * except a "This session" Interact grant, which lasts only as long as its Session),
 * the requests agents are waiting on (shown on the toolbar badge and in the
 * popup until the user allows or denies them), the Blocked sites, for
 * which consent can never be granted (kept in storage until unblocked), and
 * the Read any site switch (ADR 0005).
 */
import { siteOfInput, type ConsentLevel, type Grant, type PolicyState, type SessionOwner } from "./policy.ts";

/** A Site an agent asked to read or to act on, which Apps asked, and which of their Sessions still wait. */
export interface PendingRequest {
  site: string;
  level: ConsentLevel;
  apps: string[];
  /** The live Sessions that asked: a "This session" grant goes to each of them. */
  sessions: SessionOwner[];
}

/** How long an Interact grant lasts: until revoked, or only for the Sessions that asked. */
export type InteractDuration = "always" | "session";

/** A pending request, as the Consent keeps it. */
interface Pending {
  site: string;
  level: ConsentLevel;
  /** Every App that asked, even if its Session has ended since. */
  apps: Set<string>;
  /** The live Sessions that asked, by id: their Apps. */
  sessions: Map<string, string>;
}

/**
 * Read any site: off, on until Firefox closes (kept in memory only, so a new
 * background page starts with it off), or on always (kept in storage).
 */
export type ReadAnySite = "off" | "until-firefox-closes" | "always";

export const READ_ANY_SITE_MODES: readonly ReadAnySite[] = ["off", "until-firefox-closes", "always"];

/** What the popup shows about consent. */
export interface ConsentView {
  pending: PendingRequest[];
  grants: Grant[];
  blocked: string[];
  readAnySite: ReadAnySite;
}

/** The outcome of blocking what the user typed: the Site it was reduced to, or why it has none. */
export type BlockResult = { ok: true; site: string } | { ok: false; reason: string };

const GRANTS_KEY = "grants";
const BLOCKED_KEY = "blocked";
const READ_ANY_SITE_KEY = "readAnySite";

export class Consent {
  private grants: Grant[] = [];
  private blocked: string[] = [];
  private readAnySite: ReadAnySite = "off";
  /** By `pendingKey`: one request per Site and level. */
  private readonly pending = new Map<string, Pending>();
  private readonly loaded: Promise<void>;

  constructor(
    private readonly onChange: (view: ConsentView) => void,
    /** Whether the user pressed Stop: the policy refuses everything, and the badge says so. */
    private readonly isStopped: () => Promise<boolean> = async () => false,
  ) {
    // A saved Read any site shows on the badge from the start.
    this.loaded = this.load().then(() => this.showBadge());
  }

  /** The state the policy decides from. */
  async state(): Promise<PolicyState> {
    await this.loaded;
    const stopped = await this.isStopped();
    return { grants: [...this.grants], blocked: [...this.blocked], readAnySite: this.readAnySite !== "off", stopped };
  }

  async view(): Promise<ConsentView> {
    await this.loaded;
    return {
      pending: [...this.pending.values()].map(({ site, level, apps, sessions }) => ({
        site,
        level,
        apps: [...apps],
        sessions: [...sessions].map(([id, app]) => ({ id, app })),
      })),
      grants: [...this.grants],
      blocked: [...this.blocked],
      readAnySite: this.readAnySite,
    };
  }

  /**
   * Turn Read any site on or off. Turning it on drops the pending Read
   * requests: they are allowed now. It never covers Interact.
   */
  async setReadAnySite(mode: ReadAnySite): Promise<void> {
    await this.loaded;
    this.readAnySite = mode;
    if (mode !== "off") for (const [key, p] of this.pending) if (p.level === "read") this.pending.delete(key);
    await this.save();
    await this.changed();
  }

  /** An agent's Session needs `level` consent for `site`: show it to the user. */
  async request(site: string, level: ConsentLevel, session: SessionOwner): Promise<void> {
    await this.loaded;
    // The user may have blocked the Site since the policy refused the call: then there is nothing to ask.
    if (this.blocked.includes(site)) return;
    const key = pendingKey(site, level);
    const pending = this.pending.get(key) ?? { site, level, apps: new Set<string>(), sessions: new Map<string, string>() };
    pending.apps.add(session.app);
    pending.sessions.set(session.id, session.app);
    this.pending.set(key, pending);
    await this.changed();
  }

  async allowRead(site: string): Promise<void> {
    await this.loaded;
    this.pending.delete(pendingKey(site, "read"));
    // A request shown before the user blocked its Site can never be allowed.
    if (this.blocked.includes(site)) return this.changed();
    if (!this.grants.some((g) => g.site === site && g.level === "read")) {
      this.grants.push({ site, level: "read" });
      await this.save();
    }
    await this.changed();
  }

  /**
   * Allow agents to act on `site`: "always", which replaces any "This
   * session" grants for it, or only for the Sessions that asked ("session"),
   * until each ends. Interact implies Read, so a Read
   * request that the grant covers is dropped too.
   */
  async allowInteract(site: string, duration: InteractDuration): Promise<void> {
    await this.loaded;
    const asked = this.pending.get(pendingKey(site, "interact"));
    this.pending.delete(pendingKey(site, "interact"));
    if (this.blocked.includes(site)) return this.changed();
    const sessions = [...(asked?.sessions ?? [])].map(([id, app]) => ({ id, app }));
    const has = (session?: string) => this.grants.some((g) => isInteractGrant(g, site) && g.session?.id === session);
    if (duration === "always") {
      // "Always" covers every Session: it replaces the Site's "This session" grants.
      this.grants = this.grants.filter((g) => !isInteractGrant(g, site));
      this.grants.push({ site, level: "interact" });
    } else {
      for (const session of sessions) if (!has(session.id)) this.grants.push({ site, level: "interact", session });
    }
    // A Read request is answered too once every Session still waiting on it can now read.
    const read = this.pending.get(pendingKey(site, "read"));
    if (read) {
      let covered = false;
      for (const { id } of sessions) covered = read.sessions.delete(id) || covered;
      if (duration === "always" || (covered && read.sessions.size === 0)) this.pending.delete(pendingKey(site, "read"));
    }
    await this.save();
    await this.changed();
  }

  /** Drop the request. The agent's next attempt asks again. */
  async deny(site: string, level: ConsentLevel = "read"): Promise<void> {
    await this.loaded;
    this.pending.delete(pendingKey(site, level));
    await this.changed();
  }

  /**
   * Revoke the Site's grants. Revoking Read revokes Interact too, as
   * Interact implies Read. Revoking Interact revokes one grant: the "This
   * session" grant of the Session `session` names, else the "Always" grant.
   */
  async revoke(site: string, level: ConsentLevel = "read", session?: string): Promise<void> {
    await this.loaded;
    this.grants = this.grants.filter((g) =>
      level === "read" ? g.site !== site : !(isInteractGrant(g, site) && g.session?.id === session),
    );
    await this.save();
    await this.changed();
  }

  /**
   * The Session has ended: its "This session" grants end with it, and its
   * Interact requests are dropped once no live Session is waiting on them.
   */
  async endSession(id: string): Promise<void> {
    await this.loaded;
    const before = this.grants.length;
    this.grants = this.grants.filter((g) => !(g.level === "interact" && g.session?.id === id));
    let dropped = false;
    for (const [key, p] of this.pending) {
      if (!p.sessions.delete(id)) continue;
      if (p.level === "interact" && p.sessions.size === 0) {
        this.pending.delete(key);
        dropped = true;
      }
    }
    if (dropped || this.grants.length !== before) await this.changed();
  }

  /** Every Session has ended, as when the Daemon's link drops. */
  async endAllSessions(): Promise<void> {
    await this.loaded;
    const before = this.grants.length + this.pending.size;
    this.grants = this.grants.filter((g) => g.level !== "interact" || g.session === undefined);
    for (const [key, p] of this.pending) {
      p.sessions.clear();
      if (p.level === "interact") this.pending.delete(key);
    }
    if (this.grants.length + this.pending.size !== before) await this.changed();
  }

  /**
   * Block the Site of what the user typed (a host or a URL): revoke its grant
   * and drop its request. Unblocking it later restores neither.
   */
  async block(input: string): Promise<BlockResult> {
    await this.loaded;
    const typed = siteOfInput(input);
    if ("error" in typed) return { ok: false, reason: typed.error };
    const { site } = typed;
    this.pending.delete(pendingKey(site, "read"));
    this.pending.delete(pendingKey(site, "interact"));
    if (!this.blocked.includes(site)) this.blocked.push(site);
    this.grants = this.grants.filter((g) => g.site !== site);
    await this.save();
    await this.changed();
    return { ok: true, site };
  }

  async unblock(site: string): Promise<void> {
    await this.loaded;
    this.blocked = this.blocked.filter((s) => s !== site);
    await this.save();
    await this.changed();
  }

  private async load(): Promise<void> {
    const {
      [GRANTS_KEY]: stored,
      [BLOCKED_KEY]: blocked,
      [READ_ANY_SITE_KEY]: readAnySite,
    } = await browser.storage.local.get([GRANTS_KEY, BLOCKED_KEY, READ_ANY_SITE_KEY]);
    // Only grants that last are stored: a "This session" grant never outlives its Session.
    this.grants = Array.isArray(stored)
      ? stored
          .filter((g) => typeof g?.site === "string" && (g.level === "read" || g.level === "interact"))
          .map((g): Grant => ({ site: g.site, level: g.level }))
      : [];
    this.blocked = Array.isArray(blocked) ? blocked.filter((s): s is string => typeof s === "string") : [];
    this.readAnySite = readAnySite === "always" ? "always" : "off";
  }

  private async save(): Promise<void> {
    const lasting = this.grants.filter((g) => g.level === "read" || g.session === undefined);
    await browser.storage.local.set({
      [GRANTS_KEY]: lasting,
      [BLOCKED_KEY]: this.blocked,
      // "Until Firefox closes" must not outlive this background page, so it is stored as "off".
      // "off" is stored, not removed: Firefox's `remove` can resolve before the change is on disk.
      [READ_ANY_SITE_KEY]: this.readAnySite === "always" ? "always" : "off",
    });
  }

  private async changed(): Promise<void> {
    await this.showBadge();
    this.onChange(await this.view());
  }

  /** The badge: STOP while stopped, else the number of pending requests, else ANY while Read any site is on. */
  async showBadge(): Promise<void> {
    if (await this.isStopped()) {
      await browser.browserAction.setBadgeText({ text: "STOP" });
      await browser.browserAction.setTitle({ title: "QuickBrownFox: stopped. Agents can do nothing until you press Resume." });
      return;
    }
    const count = this.pending.size;
    // A pending request needs the user more than a reminder that Read any site is on.
    const on = this.readAnySite !== "off";
    await browser.browserAction.setBadgeText({ text: count > 0 ? String(count) : on ? "ANY" : "" });
    await browser.browserAction.setTitle({ title: on ? "QuickBrownFox: agents may read any site" : null });
  }
}

/** Whether `grant` is an Interact grant for `site`, of either duration. */
function isInteractGrant(grant: Grant, site: string): grant is Extract<Grant, { level: "interact" }> {
  return grant.site === site && grant.level === "interact";
}

function pendingKey(site: string, level: ConsentLevel): string {
  return `${level} ${site}`;
}
