/**
 * The popup's link to the background page, which holds all state. The popup
 * asks for the state when it opens, then follows the notices the background
 * page sends while it is open.
 */
import { useEffect, useState } from "react";
import type { AuditView } from "../audit-view.ts";
import type { ConsentView } from "../consent.ts";
import type { LinkStatus } from "../daemon-link.ts";
import type { PopupNotice, PopupRequest } from "../popup-messages.ts";

export const ask = <T,>(request: PopupRequest) => browser.runtime.sendMessage(request) as Promise<T>;

export interface PopupState {
  /** Undefined until the background page answers. */
  status?: LinkStatus;
  consent?: ConsentView;
  audit?: AuditView;
  /** Shows a consent view the background page answered with. */
  showConsent: (view: ConsentView) => void;
}

export function useBackground(): PopupState {
  const [status, setStatus] = useState<LinkStatus>();
  const [consent, setConsent] = useState<ConsentView>();
  const [audit, setAudit] = useState<AuditView>();

  useEffect(() => {
    const refreshAudit = () => void ask<AuditView>({ type: "audit" }).then(setAudit);
    const listener = (message: PopupNotice) => {
      if (message?.type === "status-changed") setStatus(message.status);
      if (message?.type === "consent-changed") setConsent(message.consent);
      if (message?.type === "audit-changed") refreshAudit();
    };
    browser.runtime.onMessage.addListener(listener);
    void ask<LinkStatus>({ type: "status" }).then(setStatus);
    void ask<ConsentView>({ type: "consent" }).then(setConsent);
    refreshAudit();
    return () => browser.runtime.onMessage.removeListener(listener);
  }, []);

  return { status, consent, audit, showConsent: setConsent };
}
