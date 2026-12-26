/**
 * The user's consent: the grants they gave (kept in storage until revoked,
 * except a "This session" Interact grant, which lasts only as long as its Session),
 * the requests agents are waiting on (shown on the toolbar badge and in the
 * popup until the user allows or denies them), the Blocked sites, for
 * which consent can never be granted (kept in storage until unblocked), the
 * Read-only sites, where no Interact consent counts (kept in storage until lifted, ADR 0015), the
 * Read any site switch (ADR 0005), the Interaction switch (ADR 0015), and
 * whether steps wait for the user (ADR 0011).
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

/**
 * What became of a request, as a step that waits on it needs it: the user said
 * no ("denied"); or the policy may say otherwise now, so ask it again
 * ("changed"); or nothing may come of the step any more ("over").
 */
export type ConsentAnswer = "denied" | "changed" | "over";

/** One Session's request for consent. `answer` settles once, and never fails. */
export interface AskedConsent {
  site: string;
  level: ConsentLevel;
  answer: Promise<ConsentAnswer>;
}

/** A step that may wait for consent, while it runs. */
export interface RunningStep {
  /** The id of the Session that runs it. */
  session: string | undefined;
  /** Its Session ended or the user pressed Stop since it began: it may neither wait nor run again. */
  over: boolean;
}

/** A Session's wait on a pending request, which `settle` ends. */
interface Wait {
  asked: AskedConsent;
  settle(answer: ConsentAnswer): void;
}

/** A pending request, as the Consent keeps it. */
interface Pending {
  site: string;
  level: ConsentLevel;
  /** Every App that asked, even if its Session has ended since. */
  apps: Set<string>;
  /** The live Sessions that asked, by id: their Apps. */
  sessions: Map<string, string>;
  /** What the steps of each Session wait on, by its id, until it is answered. */
  waiting: Map<string, Wait>;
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
  /** The Read-only sites. Their Interact grants are paused. */
  readOnly: string[];
  readAnySite: ReadAnySite;
  /** Agents may act where they have Interact consent. While false, the Interact grants are paused. */
  interaction: boolean;
  /** A step without consent waits for the user's answer, rather than fail at once. */
  waits: boolean;
}

/** The outcome of blocking what the user typed, or making it read-only: the Site it was reduced to, or why it has none. */
export type SiteResult = { ok: true; site: string } | { ok: false; reason: string };

const GRANTS_KEY = "grants";
const BLOCKED_KEY = "blocked";
const READ_ONLY_KEY = "readOnlySites";
const READ_ANY_SITE_KEY = "readAnySite";
const WAITS_KEY = "waitForConsent";
const INTERACTION_KEY = "interaction";

export class Consent {
  private grants: Grant[] = [];
  private blocked: string[] = [];
  private readOnly: string[] = [];
  private readAnySite: ReadAnySite = "off";
  private waits = true;
  private interaction = true;
  /** By `pendingKey`: one request per Site and level. */
  private readonly pending = new Map<string, Pending>();
  private readonly steps = new Set<RunningStep>();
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
    return {
      grants: [...this.grants],
      blocked: [...this.blocked],
      readOnly: [...this.readOnly],
      readAnySite: this.readAnySite !== "off",
      interactionOff: !this.interaction,
      stopped,
    };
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
      readOnly: [...this.readOnly],
      readAnySite: this.readAnySite,
      interaction: this.interaction,
      waits: this.waits,
    };
  }

  /** Whether a step without consent waits for the user. Only the popup changes it. */
  async stepsWait(): Promise<boolean> {
    await this.loaded;
    return this.waits;
  }

  async setWaits(on: boolean): Promise<void> {
    await this.loaded;
    this.waits = on;
    // A step that waits fails now, too.
    if (!on) this.askAgain();
    await this.save();
    await this.changed();
  }

  /**
   * Turn Read any site on or off. Turning it on drops the pending Read
   * requests: they are allowed now. It never covers Interact.
   */
  async setReadAnySite(mode: ReadAnySite): Promise<void> {
    await this.loaded;
    this.readAnySite = mode;
    if (mode !== "off") this.dropAll("read");
    await this.save();
    await this.changed();
  }

  /**
   * Turn Interaction on or off (ADR 0015). Turning it off drops the pending
   * Interact requests for good, and keeps the grants for when it is on again.
   * An action that has started finishes.
   */
  async setInteraction(on: boolean): Promise<void> {
    await this.loaded;
    this.interaction = on;
    if (!on) this.dropAll("interact");
    await this.save();
    await this.changed();
  }

  /**
   * An agent's Session needs `level` consent for `site`: show it to the user.
   * Gives the request, whose answer a step may wait for, or undefined if there is nothing to ask.
   */
  async request(site: string, level: ConsentLevel, session: SessionOwner): Promise<AskedConsent | undefined> {
    await this.loaded;
    // The user may have blocked the Site, made it read-only or turned Interaction off since the policy refused the call.
    if (this.blocked.includes(site) || (level === "interact" && this.actingRuledOut(site))) return undefined;
    const key = pendingKey(site, level);
    const pending = this.pending.get(key) ?? { site, level, apps: new Set(), sessions: new Map(), waiting: new Map() };
    pending.apps.add(session.app);
    pending.sessions.set(session.id, session.app);
    this.pending.set(key, pending);
    // Made before the popup hears of the request, so that no answer is missed.
    const wait = pending.waiting.get(session.id) ?? newWait(site, level);
    pending.waiting.set(session.id, wait);
    await this.changed();
    return wait.asked;
  }

  /** Whether the user ruled out acting on `site`, whatever its Interact grants: Interaction is off, or the Site is read-only. */
  private actingRuledOut(site: string): boolean {
    return !this.interaction || this.readOnly.includes(site);
  }

  /** A step of the Session begins: until `endStep`, its `over` says whether it may still wait and run again. */
  beginStep(session: string | undefined): RunningStep {
    const step = { session, over: false };
    this.steps.add(step);
    return step;
  }

  endStep(step: RunningStep): void {
    this.steps.delete(step);
  }

  /** The user pressed Stop: no step that runs now waits or runs again. Requests stay, for the user to answer. */
  endSteps(): void {
    for (const step of this.steps) step.over = true;
    for (const pending of this.pending.values()) settleWaits(pending, "over");
  }

  /** Have every step that waits ask the policy again: it may now refuse for another reason. Requests stay. */
  askAgain(): void {
    for (const pending of this.pending.values()) settleWaits(pending, "changed");
  }

  /** The request is answered, or can't be any more: take it away, and tell the steps that wait on it. */
  private drop(key: string, answer: ConsentAnswer): void {
    const pending = this.pending.get(key);
    this.pending.delete(key);
    if (pending) settleWaits(pending, answer);
  }

  /** Take away every request for `level`, and have the steps that wait on one ask the policy again. */
  private dropAll(level: ConsentLevel): void {
    for (const [key, pending] of this.pending) if (pending.level === level) this.drop(key, "changed");
  }

  async allowRead(site: string): Promise<void> {
    await this.loaded;
    // A request shown before the user blocked its Site can never be allowed.
    const isNew = !this.blocked.includes(site) && !this.grants.some((g) => g.site === site && g.level === "read");
    if (isNew) this.grants.push({ site, level: "read" });
    // After the grant, which a step that waits then finds.
    this.drop(pendingKey(site, "read"), "changed");
    if (isNew) await this.save();
    await this.changed();
  }

  /**
   * Allow agents to act on `site`: "always", which replaces any "This
   * session" grants for it, or only for `shown` ("session"), until each ends.
   * `shown` is the ids of the Sessions the popup named when the user pressed:
   * one that asked since, or has ended, gets nothing. Interact implies Read,
   * so a press answers the Site's Read and Interact requests alike, once no
   * Session is left waiting on them.
   */
  async allowInteract(site: string, duration: "always"): Promise<void>;
  async allowInteract(site: string, duration: "session", shown: readonly string[]): Promise<void>;
  async allowInteract(site: string, duration: InteractDuration, shown: readonly string[] = []): Promise<void> {
    await this.loaded;
    // Pressed in a popup drawn before the user ruled out acting there: it grants nothing, and a Read request stays to answer.
    if (this.actingRuledOut(site)) return this.changed();
    const keys = [pendingKey(site, "read"), pendingKey(site, "interact")];
    if (this.blocked.includes(site)) {
      for (const key of keys) this.drop(key, "changed");
      return this.changed();
    }
    if (duration === "always") {
      // "Always" covers every Session: it replaces the Site's "This session" grants.
      this.grants = this.grants.filter((g) => !isInteractGrant(g, site));
      this.grants.push({ site, level: "interact" });
      for (const key of keys) this.drop(key, "changed");
    } else {
      for (const id of shown) this.allowSession(site, id, keys);
    }
    await this.save();
    await this.changed();
  }

  /** Let the Session `id` act on `site`, if it waits on one of the Site's requests (`keys`), and stop it waiting. */
  private allowSession(site: string, id: string, keys: string[]): void {
    for (const key of keys) {
      const request = this.pending.get(key);
      const app = request?.sessions.get(id);
      if (!request || app === undefined) continue;
      if (!this.grants.some((g) => isInteractGrant(g, site) && g.session?.id === id)) {
        this.grants.push({ site, level: "interact", session: { id, app } });
      }
      request.sessions.delete(id);
      settleWait(request, id, "changed");
      if (request.sessions.size === 0) this.pending.delete(key);
    }
  }

  /** Drop the request: a step that waits on it fails. The agent's next attempt asks again. */
  async deny(site: string, level: ConsentLevel = "read"): Promise<void> {
    await this.loaded;
    this.drop(pendingKey(site, level), "denied");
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
    for (const step of this.steps) if (step.session === id) step.over = true;
    await this.loaded;
    const before = this.grants.length;
    this.grants = this.grants.filter((g) => !(g.level === "interact" && g.session?.id === id));
    let waited = false;
    for (const [key, p] of this.pending) {
      if (!p.sessions.delete(id)) continue;
      settleWait(p, id, "over");
      waited = true;
      if (p.level === "interact" && p.sessions.size === 0) this.pending.delete(key);
    }
    // A Read request stays, but an open popup must stop offering it "this session" for this Session.
    if (waited || this.grants.length !== before) await this.changed();
  }

  /** Every Session has ended, as when the Daemon's link drops. */
  async endAllSessions(): Promise<void> {
    for (const step of this.steps) step.over = true;
    await this.loaded;
    const before = this.grants.length;
    const waited = [...this.pending.values()].some((p) => p.sessions.size > 0);
    this.grants = this.grants.filter((g) => g.level !== "interact" || g.session === undefined);
    for (const [key, p] of this.pending) {
      p.sessions.clear();
      settleWaits(p, "over");
      if (p.level === "interact") this.pending.delete(key);
    }
    if (waited || this.grants.length !== before) await this.changed();
  }

  /**
   * Block the Site of what the user typed (a host or a URL): revoke its grant
   * and drop its request. Unblocking it later restores neither. A Read-only
   * site stays one, so that unblocking never lets agents act there.
   */
  async block(input: string): Promise<SiteResult> {
    await this.loaded;
    const typed = siteOfInput(input, "block");
    if ("error" in typed) return { ok: false, reason: typed.error };
    const { site } = typed;
    if (!this.blocked.includes(site)) this.blocked.push(site);
    this.grants = this.grants.filter((g) => g.site !== site);
    this.drop(pendingKey(site, "read"), "changed");
    this.drop(pendingKey(site, "interact"), "changed");
    // A step may wait for the consent of a frame on one of the Site's pages: it is refused now, too.
    this.askAgain();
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

  /**
   * Make `site` read-only (ADR 0015): drop its Interact request for good, and
   * keep its grants for when it is lifted. An action that has started finishes.
   */
  async makeReadOnly(site: string): Promise<void> {
    await this.loaded;
    if (!this.readOnly.includes(site)) this.readOnly.push(site);
    this.drop(pendingKey(site, "interact"), "changed");
    // A step may wait for the consent of a frame on one of the Site's pages: it is refused now, too.
    this.askAgain();
    await this.save();
    await this.changed();
  }

  /** `makeReadOnly` for the Site of what the user typed (a host or a URL). */
  async makeTypedReadOnly(input: string): Promise<SiteResult> {
    const typed = siteOfInput(input, "make read-only");
    if ("error" in typed) return { ok: false, reason: typed.error };
    await this.makeReadOnly(typed.site);
    return { ok: true, site: typed.site };
  }

  /** The Site is no longer read-only: the Interact grants it has count again. */
  async liftReadOnly(site: string): Promise<void> {
    await this.loaded;
    this.readOnly = this.readOnly.filter((s) => s !== site);
    await this.save();
    await this.changed();
  }

  private async load(): Promise<void> {
    const {
      [GRANTS_KEY]: stored,
      [BLOCKED_KEY]: blocked,
      [READ_ONLY_KEY]: readOnly,
      [READ_ANY_SITE_KEY]: readAnySite,
      [WAITS_KEY]: waits,
      [INTERACTION_KEY]: interaction,
    } = await browser.storage.local.get([GRANTS_KEY, BLOCKED_KEY, READ_ONLY_KEY, READ_ANY_SITE_KEY, WAITS_KEY, INTERACTION_KEY]);
    // Only grants that last are stored: a "This session" grant never outlives its Session.
    this.grants = Array.isArray(stored)
      ? stored
          .filter((g) => typeof g?.site === "string" && (g.level === "read" || g.level === "interact"))
          .map((g): Grant => ({ site: g.site, level: g.level }))
      : [];
    this.blocked = storedSites(blocked);
    this.readOnly = storedSites(readOnly);
    this.readAnySite = readAnySite === "always" ? "always" : "off";
    this.waits = waits !== false;
    this.interaction = interaction !== false;
  }

  private async save(): Promise<void> {
    const lasting = this.grants.filter((g) => g.level === "read" || g.session === undefined);
    await browser.storage.local.set({
      [GRANTS_KEY]: lasting,
      [BLOCKED_KEY]: this.blocked,
      [READ_ONLY_KEY]: this.readOnly,
      // "Until Firefox closes" must not outlive this background page, so it is stored as "off".
      // "off" is stored, not removed: Firefox's `remove` can resolve before the change is on disk.
      [READ_ANY_SITE_KEY]: this.readAnySite === "always" ? "always" : "off",
      [WAITS_KEY]: this.waits,
      [INTERACTION_KEY]: this.interaction,
    });
  }

  private async changed(): Promise<void> {
    await this.showBadge();
    this.onChange(await this.view());
  }

  /**
   * The badge: STOP while stopped, else the number of pending requests, else ANY while Read any site is on.
   * That Interaction is off shows only in the tooltip.
   */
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
    await browser.browserAction.setTitle({ title: tooltip(on, this.interaction) });
  }
}

/** The toolbar button's tooltip while not stopped: null is the manifest's own. */
function tooltip(readAnySite: boolean, interaction: boolean): string | null {
  if (readAnySite) return `QuickBrownFox: agents may read any site${interaction ? "" : ". Interaction is off, so they can't act on any"}`;
  return interaction ? null : "QuickBrownFox: interaction is off. Agents can't act on any site";
}

/** A list of Sites as it was stored. */
function storedSites(stored: unknown): string[] {
  return Array.isArray(stored) ? stored.filter((s): s is string => typeof s === "string") : [];
}

/** Whether `grant` is an Interact grant for `site`, of either duration. */
function isInteractGrant(grant: Grant, site: string): grant is Extract<Grant, { level: "interact" }> {
  return grant.site === site && grant.level === "interact";
}

function pendingKey(site: string, level: ConsentLevel): string {
  return `${level} ${site}`;
}

function newWait(site: string, level: ConsentLevel): Wait {
  let settle!: (answer: ConsentAnswer) => void;
  const answer = new Promise<ConsentAnswer>((resolve) => (settle = resolve));
  return { asked: { site, level, answer }, settle };
}

/** Tell the steps of the Session `id` that wait on the request what became of it. Its next request waits afresh. */
function settleWait(pending: Pending, id: string, answer: ConsentAnswer): void {
  pending.waiting.get(id)?.settle(answer);
  pending.waiting.delete(id);
}

function settleWaits(pending: Pending, answer: ConsentAnswer): void {
  for (const id of [...pending.waiting.keys()]) settleWait(pending, id, answer);
}
