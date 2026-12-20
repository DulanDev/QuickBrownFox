/**
 * The wait for the user's consent (ADR 0011). A step refused for want of
 * consent waits for the user to answer its request in the popup, up to a
 * limit, and then runs again from its start. So the policy decides afresh, on
 * the page the tab shows by then: a wait never widens what a step may do.
 */
import { CONSENT_WAIT_MS, ErrorCodes, RpcError, WAITS_FOR_CONSENT, workLimit, type ConsentWaitParams, type RpcHandler, type SessionRef } from "@quickbrownfox/protocol";
import type { AskedConsent, Consent, ConsentAnswer } from "./consent.ts";
import { levelName, siteOf } from "./policy.ts";

/** A refusal for want of consent that the user has been asked for. */
export class NoConsentError extends RpcError {
  constructor(
    message: string,
    readonly asked: AskedConsent,
    /** The URL of the tab's page when the policy refused it. */
    readonly pageUrl: string,
  ) {
    super(ErrorCodes.noConsent, message);
  }
}

/**
 * `handler`, which waits for the user when it lacks consent, if `method` is
 * one that can be run again. `runsAgain` is called with the params before each further run.
 */
export function waitingForConsent(
  method: string,
  handler: RpcHandler,
  consent: Consent,
  runsAgain: (params: unknown) => Promise<void>,
): RpcHandler {
  if (!WAITS_FOR_CONSENT.has(method)) return handler;
  return async (params: ConsentWaitParams & { session?: Partial<SessionRef>; tabId?: unknown }) => {
    const deadline = Date.now() + waitMs(params);
    const step = consent.beginStep(params.session?.id);
    try {
      for (;;) {
        try {
          return await withinWorkLimit(method, async () => handler(params));
        } catch (error) {
          if (!(error instanceof NoConsentError)) throw error;
          const msLeft = deadline - Date.now();
          if (msLeft <= 0 || !(await consent.stepsWait()) || step.over) throw error;
          const answer = await answerTo(error, params.tabId, msLeft);
          if (answer === "denied") throw deniedError(error.asked);
          if (answer !== "changed") throw error;
          await runsAgain(params);
          // Its Session may have ended, or the user pressed Stop, since the answer.
          if (step.over) throw error;
        }
      }
    } finally {
      consent.endStep(step);
    }
  };
}

/** How long the step may wait: what the Daemon says is left of its call, within the limit. */
function waitMs({ consentWaitMs }: ConsentWaitParams): number {
  return typeof consentWaitMs === "number" && consentWaitMs > 0 ? Math.min(consentWaitMs, CONSENT_WAIT_MS) : 0;
}

/**
 * What became of the request, or undefined if nothing did within `ms`. The tab
 * closing, or moving to another Site, changes what the step needs, too.
 */
async function answerTo({ asked, pageUrl }: NoConsentError, tabId: unknown, ms: number): Promise<ConsentAnswer | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)));
  const move = typeof tabId === "number" ? siteLeft(tabId, siteOf(pageUrl)) : undefined;
  try {
    return await Promise.race([asked.answer, late, ...(move ? [move.done] : [])]);
  } finally {
    clearTimeout(timer);
    move?.stop();
  }
}

/** Settles once the tab shows a page that is not on `site`, or is closed. */
function siteLeft(tabId: number, site: string | undefined): { done: Promise<"changed">; stop(): void } {
  let settle!: (answer: "changed") => void;
  const done = new Promise<"changed">((resolve) => (settle = resolve));
  const onUrl = (url: string | undefined) => {
    if (url !== undefined && siteOf(url) !== site) settle("changed");
  };
  const onUpdated = (_: number, { url }: { url?: string }) => onUrl(url);
  const onRemoved = (removed: number) => {
    if (removed === tabId) settle("changed");
  };
  browser.tabs.onUpdated.addListener(onUpdated, { tabId, properties: ["url"] });
  browser.tabs.onRemoved.addListener(onRemoved);
  // It may have moved since the policy refused it.
  browser.tabs.get(tabId).then((tab) => onUrl(tab.url), () => settle("changed"));
  return {
    done,
    stop() {
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.tabs.onRemoved.removeListener(onRemoved);
    },
  };
}

/**
 * Fails a run that takes longer than `method` may work. The Daemon's timeout
 * has to leave room for the wait, so it would tell of a page that hangs only much later.
 */
async function withinWorkLimit(method: string, run: () => Promise<unknown>): Promise<unknown> {
  const limit = workLimit(method);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RpcError(ErrorCodes.timeout, `${method} timed out after ${limit} ms`)), limit);
  });
  try {
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}

function deniedError({ site, level }: AskedConsent): RpcError {
  return new RpcError(
    ErrorCodes.denied,
    `the user said no to ${levelName(level)} consent for ${site}: they pressed Deny in the QuickBrownFox popup. ` +
      "Don't ask them again and don't retry, unless they tell you to.",
  );
}
