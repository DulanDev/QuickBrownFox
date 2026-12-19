/**
 * Data consent: the user's agreement, in Firefox's own prompt, that the
 * extension may pass browsing activity and website content to the Daemon, and
 * so to AI apps. The manifest lists both as optional, so Firefox asks when the
 * user pairs, not when they install. Firefox keeps the answer, and the user
 * can take it back in about:addons at any time.
 *
 * Read and Interact consent, per Site, come on top of it.
 */
import { ErrorCodes, RpcError, type RpcHandler } from "@quickbrownfox/protocol";

/** What agent calls can share, in Firefox's words: tab URLs and titles; and what pages hold, show and request. */
const SHARED_DATA: browser.permissions.Permissions = { data_collection: ["browsingActivity", "websiteContent"] };

export const NO_DATA_CONSENT_MESSAGE =
  "the user has not yet let QuickBrownFox share browsing activity and website content with AI apps. " +
  "Ask the user to click the QuickBrownFox button in the Firefox toolbar, press Allow sharing in its popup, " +
  "and accept Firefox's prompt. Then try again.";

/** Whether the user has agreed. */
export const hasDataConsent = (): Promise<boolean> => browser.permissions.contains(SHARED_DATA);

/**
 * Has Firefox ask the user. Only a user's own click or key press in the popup
 * can: call it there at once, before any await. Firefox does not ask again for
 * what the user has already agreed to.
 */
export const requestDataConsent = (): Promise<boolean> => browser.permissions.request(SHARED_DATA);

/** Calls `onChange` whenever the user agrees, or takes it back. */
export function watchDataConsent(onChange: (given: boolean) => void): void {
  const check = () => void hasDataConsent().then(onChange);
  browser.permissions.onAdded.addListener(check);
  browser.permissions.onRemoved.addListener(check);
}

/**
 * `handler`, refused without data consent. Asked again once it ends, so
 * neither a result nor an error gets out if the user took it back meanwhile.
 */
export function withDataConsent(handler: RpcHandler): RpcHandler {
  const require = async () => {
    if (!(await hasDataConsent())) throw new RpcError(ErrorCodes.noConsent, NO_DATA_CONSENT_MESSAGE);
  };
  return async (params) => {
    await require();
    try {
      return await handler(params);
    } finally {
      await require();
    }
  };
}
