/**
 * The script of the extension's two pages, the popup and the welcome page (see
 * welcome.tsx).
 *
 * The popup: shows the connection and Pairing state, takes the Pairing code,
 * and un-pairs. It lists agents' requests to read a Site, with Allow Read, Allow
 * Interact for this session and Deny, and to act on one, with Allow Interact this session or always, Never, and Deny;
 * the tab groups that ended Sessions left open, each with Close, the Read any site switch, the Interaction switch, whether steps wait for an answer, the Sites agents may read and may act on, each with Revoke and Make read-only,
 * the Read-only sites, each with Lift, the Blocked sites, each with Unblock, eval, with its warning and the buttons that turn it on and off, and the newest entries of the audit
 * log. The Stop group halts every agent, and Resume lets them carry on. All
 * state lives in the background page; this only shows it.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Welcome } from "../welcome/welcome.tsx";
import { Audit } from "./audit.tsx";
import { useBackground } from "./background.ts";
import { Blocked, Grants, Interaction, InteractGrants, ReadAnySite, ReadOnly, Requests, Waiting } from "./consent.tsx";
import { EvalControl } from "./eval.tsx";
import { Leftovers } from "./leftovers.tsx";
import { Connection } from "./pairing.tsx";
import { StopControl } from "./stop.tsx";
import { StatusPill } from "./ui.tsx";

function Popup() {
  const { status, consent, audit, stopped, evalOn, dataConsent, leftovers, showStopped, showConsent, showEval, showLeftovers } = useBackground();
  // Lay out once, with everything the background page holds: a popup that grows
  // as each answer arrives makes Firefox resize its panel under the user's pointer.
  if (!status || !consent || !audit || stopped === undefined || evalOn === undefined || dataConsent === undefined || !leftovers) return null;
  return (
    <>
      <header>
        <img src="icon.svg" alt="" width="22" height="22" />
        <h1>QuickBrownFox</h1>
        <StatusPill connection={status.connection} stopped={stopped} />
      </header>
      <main>
        {/* Stop comes first, where the user finds it at once. */}
        <StopControl stopped={stopped} show={showStopped} />
        {/* A waiting agent comes next. */}
        <Requests view={consent} show={showConsent} />
        {/* Only there while there is something to close, so it goes where it shows without scrolling. */}
        <Leftovers groups={leftovers} show={showLeftovers} />
        <Connection status={status} dataConsent={dataConsent} />
        <ReadAnySite view={consent} show={showConsent} />
        <Interaction view={consent} show={showConsent} />
        <Waiting view={consent} show={showConsent} />
        <Grants view={consent} show={showConsent} />
        <InteractGrants view={consent} show={showConsent} />
        <ReadOnly view={consent} show={showConsent} />
        <Blocked view={consent} show={showConsent} />
        <EvalControl on={evalOn} show={showEval} />
        <Audit audit={audit} />
      </main>
    </>
  );
}

const root = document.getElementById("root");
if (root) {
  // welcome.html loads this script too, so that the extension ships React once.
  const Page = root.dataset.page === "welcome" ? Welcome : Popup;
  createRoot(root).render(
    <StrictMode>
      <Page />
    </StrictMode>,
  );
}
