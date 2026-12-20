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
import type { LeftoverGroup } from "../tabs.ts";

export const ask = <T,>(request: PopupRequest) => browser.runtime.sendMessage(request) as Promise<T>;

export interface PopupState {
  /** Undefined until the background page answers. */
  status?: LinkStatus;
  consent?: ConsentView;
  audit?: AuditView;
  /** The user pressed Stop and not Resume. */
  stopped?: boolean;
  /** The user has let the extension share data with AI apps. */
  dataConsent?: boolean;
  /** The user has turned `eval` on. */
  evalOn?: boolean;
  /** The agent tab groups that no live Session owns. */
  leftovers?: LeftoverGroup[];
  /** Shows the leftover groups the background page answered with. */
  showLeftovers: (groups: LeftoverGroup[]) => void;
  /** Shows the `eval` setting the background page answered with. */
  showEval: (on: boolean) => void;
  /** Shows the Stop state the background page answered with. */
  showStopped: (stopped: boolean) => void;
  /** Shows a consent view the background page answered with. */
  showConsent: (view: ConsentView) => void;
}

export function useBackground(): PopupState {
  const [status, setStatus] = useState<LinkStatus>();
  const [consent, setConsent] = useState<ConsentView>();
  const [audit, setAudit] = useState<AuditView>();
  const [stopped, setStopped] = useState<boolean>();
  const [evalOn, setEvalOn] = useState<boolean>();
  const [dataConsent, setDataConsent] = useState<boolean>();
  const [leftovers, setLeftovers] = useState<LeftoverGroup[]>();

  useEffect(() => {
    const refreshAudit = () => void ask<AuditView>({ type: "audit" }).then(setAudit);
    const refreshLeftovers = () => void ask<LeftoverGroup[]>({ type: "leftovers" }).then(setLeftovers);
    const listener = (message: PopupNotice) => {
      if (message?.type === "status-changed") setStatus(message.status);
      if (message?.type === "consent-changed") setConsent(message.consent);
      if (message?.type === "audit-changed") refreshAudit();
      if (message?.type === "stop-changed") setStopped(message.stopped);
      if (message?.type === "eval-changed") setEvalOn(message.on);
      if (message?.type === "data-consent-changed") setDataConsent(message.given);
      if (message?.type === "leftovers-changed") refreshLeftovers();
    };
    browser.runtime.onMessage.addListener(listener);
    void ask<LinkStatus>({ type: "status" }).then(setStatus);
    void ask<ConsentView>({ type: "consent" }).then(setConsent);
    refreshAudit();
    void ask<boolean>({ type: "stop-state" }).then(setStopped);
    void ask<boolean>({ type: "eval-state" }).then(setEvalOn);
    void ask<boolean>({ type: "data-consent" }).then(setDataConsent);
    refreshLeftovers();
    return () => browser.runtime.onMessage.removeListener(listener);
  }, []);

  return {
    status,
    consent,
    audit,
    stopped,
    evalOn,
    dataConsent,
    leftovers,
    showStopped: setStopped,
    showConsent: setConsent,
    showEval: setEvalOn,
    showLeftovers: setLeftovers,
  };
}
