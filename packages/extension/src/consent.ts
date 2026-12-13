/**
 * The user's consent: the grants they gave (kept in storage until revoked),
 * the requests agents are waiting on (shown on the toolbar badge and in the
 * popup until the user allows or denies them), the Blocked sites, for
 * which consent can never be granted (kept in storage until unblocked), and
 * the Read any site switch (ADR 0005).
 */
import { siteOfInput, type Grant, type PolicyState } from "./policy.ts";

/** A Site an agent asked to read, and which Apps asked. */
export interface PendingRequest {
  site: string;
  apps: string[];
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
  private readonly pending = new Map<string, Set<string>>();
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
      pending: [...this.pending].map(([site, apps]) => ({ site, apps: [...apps] })),
      grants: [...this.grants],
      blocked: [...this.blocked],
      readAnySite: this.readAnySite,
    };
  }

  /** Turn Read any site on or off. Turning it on drops the pending requests: they are allowed now. */
  async setReadAnySite(mode: ReadAnySite): Promise<void> {
    await this.loaded;
    this.readAnySite = mode;
    if (mode !== "off") this.pending.clear();
    await this.save();
    await this.changed();
  }

  /** An agent of `app` needs Read consent for `site`: show it to the user. */
  async request(site: string, app: string): Promise<void> {
    await this.loaded;
    // The user may have blocked the Site since the policy refused the call: then there is nothing to ask.
    if (this.blocked.includes(site)) return;
    const apps = this.pending.get(site) ?? new Set<string>();
    apps.add(app);
    this.pending.set(site, apps);
    await this.changed();
  }

  async allowRead(site: string): Promise<void> {
    await this.loaded;
    this.pending.delete(site);
    // A request shown before the user blocked its Site can never be allowed.
    if (this.blocked.includes(site)) return this.changed();
    if (!this.grants.some((g) => g.site === site && g.level === "read")) {
      this.grants.push({ site, level: "read" });
      await this.save();
    }
    await this.changed();
  }

  /** Drop the request. The agent's next attempt asks again. */
  async deny(site: string): Promise<void> {
    await this.loaded;
    this.pending.delete(site);
    await this.changed();
  }

  async revoke(site: string): Promise<void> {
    await this.loaded;
    this.grants = this.grants.filter((g) => g.site !== site);
    await this.save();
    await this.changed();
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
    this.pending.delete(site);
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
    this.grants = Array.isArray(stored)
      ? stored.filter((g): g is Grant => typeof g?.site === "string" && g.level === "read")
      : [];
    this.blocked = Array.isArray(blocked) ? blocked.filter((s): s is string => typeof s === "string") : [];
    this.readAnySite = readAnySite === "always" ? "always" : "off";
  }

  private async save(): Promise<void> {
    await browser.storage.local.set({ [GRANTS_KEY]: this.grants, [BLOCKED_KEY]: this.blocked });
    // "Until Firefox closes" must not outlive this background page, so only "always" is stored.
    if (this.readAnySite === "always") await browser.storage.local.set({ [READ_ANY_SITE_KEY]: "always" });
    else await browser.storage.local.remove(READ_ANY_SITE_KEY);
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
