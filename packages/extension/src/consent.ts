/**
 * The user's consent: the grants they gave (kept in storage until revoked)
 * and the requests agents are waiting on (shown on the toolbar badge and in
 * the popup until the user allows or denies them).
 */
import type { Grant, PolicyState } from "./policy.ts";

/** A Site an agent asked to read, and which Apps asked. */
export interface PendingRequest {
  site: string;
  apps: string[];
}

/** What the popup shows about consent. */
export interface ConsentView {
  pending: PendingRequest[];
  grants: Grant[];
}

const STORAGE_KEY = "grants";

export class Consent {
  private grants: Grant[] = [];
  private readonly pending = new Map<string, Set<string>>();
  private readonly loaded: Promise<void>;

  constructor(private readonly onChange: (view: ConsentView) => void) {
    this.loaded = this.load();
  }

  /** The state the policy decides from. */
  async state(): Promise<PolicyState> {
    await this.loaded;
    return { grants: [...this.grants] };
  }

  async view(): Promise<ConsentView> {
    await this.loaded;
    return {
      pending: [...this.pending].map(([site, apps]) => ({ site, apps: [...apps] })),
      grants: [...this.grants],
    };
  }

  /** An agent of `app` needs Read consent for `site`: show it to the user. */
  async request(site: string, app: string): Promise<void> {
    await this.loaded;
    const apps = this.pending.get(site) ?? new Set<string>();
    apps.add(app);
    this.pending.set(site, apps);
    await this.changed();
  }

  async allowRead(site: string): Promise<void> {
    await this.loaded;
    this.pending.delete(site);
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

  private async load(): Promise<void> {
    const { [STORAGE_KEY]: stored } = await browser.storage.local.get(STORAGE_KEY);
    this.grants = Array.isArray(stored)
      ? stored.filter((g): g is Grant => typeof g?.site === "string" && g.level === "read")
      : [];
  }

  private save(): Promise<void> {
    return browser.storage.local.set({ [STORAGE_KEY]: this.grants });
  }

  private async changed(): Promise<void> {
    const count = this.pending.size;
    await browser.browserAction.setBadgeText({ text: count === 0 ? "" : String(count) });
    this.onChange(await this.view());
  }
}
