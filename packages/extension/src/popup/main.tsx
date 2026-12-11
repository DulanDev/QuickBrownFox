/**
 * The popup: shows the connection and Pairing state, takes the Pairing code,
 * and un-pairs. It lists agents' requests to read a Site, with Allow Read and
 * Deny, the Read any site switch, the Sites agents may read, each with Revoke,
 * the Blocked sites, each with Unblock, and the newest entries of the audit
 * log. All state lives in the background page; this only shows it.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { ConsentView } from "../consent.ts";
import type { LinkStatus } from "../daemon-link.ts";
import { Audit } from "./audit.tsx";
import { useBackground } from "./background.ts";
import { Blocked, Grants, ReadAnySite, Requests } from "./consent.tsx";
import { Connection } from "./pairing.tsx";

/** What the lists show until the background page answers: nothing granted, nothing blocked. */
const NOTHING_YET: ConsentView = { pending: [], grants: [], blocked: [], readAnySite: "off" };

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
  const lists = consent ?? NOTHING_YET;
  return (
    <>
      <header>
        <img src="icon.svg" alt="" width="22" height="22" />
        <h1>QuickBrownFox</h1>
        <StatusPill status={status} />
      </header>
      <main>
        {/* A waiting agent comes first. */}
        {consent && <Requests view={consent} show={showConsent} />}
        <Connection status={status} />
        {consent && <ReadAnySite view={consent} show={showConsent} />}
        <Grants view={lists} show={showConsent} />
        <Blocked view={lists} show={showConsent} />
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
