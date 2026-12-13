/**
 * The popup: shows the connection and Pairing state, takes the Pairing code,
 * and un-pairs. It lists agents' requests to read a Site, with Allow Read and
 * Deny, and to act on one, with Allow Interact this session or always, and Deny;
 * the Read any site switch, the Sites agents may read and may act on, each with Revoke,
 * the Blocked sites, each with Unblock, and the newest entries of the audit
 * log. All state lives in the background page; this only shows it.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { LinkStatus } from "../daemon-link.ts";
import { Audit } from "./audit.tsx";
import { useBackground } from "./background.ts";
import { Blocked, Grants, InteractGrants, ReadAnySite, Requests } from "./consent.tsx";
import { Connection } from "./pairing.tsx";

/** The header's short word for how the link to the Daemon stands; the Connection group says it in full. */
function StatusPill({ status }: { status?: LinkStatus }) {
  const [tone, word] = !status
    ? ["idle", "Looking…"]
    : status.connection === "connected"
      ? ["ok", "Connected"]
      : status.connection === "refused"
        ? ["warn", "Refused"]
        : ["idle", "Not connected"];
  return (
    <span className="pill" data-tone={tone}>
      {word}
    </span>
  );
}

function Popup() {
  const { status, consent, audit, showConsent } = useBackground();
  // Lay out once, with everything the background page holds: a popup that grows
  // as each answer arrives makes Firefox resize its panel under the user's pointer.
  if (!status || !consent || !audit) return null;
  return (
    <>
      <header>
        <img src="icon.svg" alt="" width="22" height="22" />
        <h1>QuickBrownFox</h1>
        <StatusPill status={status} />
      </header>
      <main>
        {/* A waiting agent comes first. */}
        <Requests view={consent} show={showConsent} />
        <Connection status={status} />
        <ReadAnySite view={consent} show={showConsent} />
        <Grants view={consent} show={showConsent} />
        <InteractGrants view={consent} show={showConsent} />
        <Blocked view={consent} show={showConsent} />
        <Audit audit={audit} />
      </main>
    </>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Popup />
    </StrictMode>,
  );
}
