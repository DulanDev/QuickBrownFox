/**
 * The Connection group: how the link to the Daemon stands, the versions, then
 * Pairing: the code, or Un-pair, and the user's OK to share data with AI apps.
 * Last, the Daemon's port.
 */
import { useEffect, useRef, useState } from "react";
import { Link, Share2, Unplug } from "lucide-react";
import { namePorts } from "@quickbrownfox/protocol";
import type { LinkStatus, PairResult } from "../daemon-link.ts";
import type { PortResult } from "../daemon-port.ts";
import { requestDataConsent } from "../data-consent.ts";
import type { PopupRequest } from "../popup-messages.ts";
import { openWelcomePage } from "../welcome-page.ts";
import { ask } from "./background.ts";
import { Button, Section, State } from "./ui.tsx";

export function Connection({ status, dataConsent }: { status?: LinkStatus; dataConsent: boolean }) {
  return (
    <Section id="connection" title="Connection">
      {!status ? (
        <State tone="idle">Looking for the QuickBrownFox Daemon…</State>
      ) : status.connection === "connected" ? (
        <State tone="ok">Connected to the QuickBrownFox Daemon on port {status.port}.</State>
      ) : status.connection === "refused" ? (
        <State tone="warn">Refused by the QuickBrownFox Daemon on port {status.port}.</State>
      ) : (
        <State tone="idle">
          Not connected. Waiting for the QuickBrownFox Daemon on {namePorts(status.ports)}. It starts when an AI app
          uses QuickBrownFox.
        </State>
      )}
      {status?.notice && <p className="notice">{status.notice}</p>}
      {status?.connection === "connecting" && <SetUpLink paired={status.paired} />}
      <Versions status={status} />
      <Pairing status={status} dataConsent={dataConsent} />
      {status && <Port status={status} />}
    </Section>
  );
}

/** The way to the welcome page, for a user whose AI app doesn't have the server yet, or who adds it to another. */
function SetUpLink({ paired }: { paired: boolean }) {
  return (
    <>
      {!paired && <p>New here? Your AI app needs the QuickBrownFox server first.</p>}
      <Button onClick={() => void openWelcomePage().then(() => window.close())}>How to set up</Button>
    </>
  );
}

/** Both halves' versions, as they update separately. The Daemon says its own only to a paired extension, just after it connects. */
function Versions({ status }: { status?: LinkStatus }) {
  const addOn = `Add-on version ${browser.runtime.getManifest().version}`;
  const linked = status?.connection === "connected" && status.paired;
  return <p className="muted">{linked ? `${addOn}, Daemon version ${status.daemonVersion ?? "unknown (0.2.0 and older don't say it)"}.` : `${addOn}.`}</p>;
}

/** How long Firefox gets to open its prompt. It drops a request whose popup closes before that. */
const PROMPT_OPENS_MS = 700;

/** Has Firefox ask for data consent. After a refusal, the popup shows Allow sharing. */
const askToShare = () => void requestDataConsent().catch((error) => console.warn(`QuickBrownFox could not ask to share data: ${String(error)}`));

/** Firefox's prompt opens where the popup is: closing the popup leaves it in clear view, and the prompt stays. */
const makeWayForPrompt = () => void setTimeout(() => window.close(), PROMPT_OPENS_MS);

function Pairing({ status, dataConsent }: { status?: LinkStatus; dataConsent: boolean }) {
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [unpairing, setUnpairing] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  // It holds a Pairing key, but the Daemon may have another profile's now.
  const refused = status?.connection === "refused";

  async function pair(event: React.FormEvent) {
    event.preventDefault();
    // At once, while Firefox still counts it as the user's press. Pairing doesn't wait for the
    // answer: until the user agrees, every agent call is refused.
    if (!dataConsent) askToShare();
    setMessage("Checking…");
    const result = await ask<PairResult>({ type: "pair", code });
    setMessage(result.ok ? "Paired." : result.reason);
    if (result.ok && !dataConsent) makeWayForPrompt();
    if (result.ok) setCode("");
    else codeInput.current?.select();
  }

  async function unpair() {
    setUnpairing(true);
    await ask({ type: "unpair" });
    setUnpairing(false);
    setMessage("Un-paired.");
  }

  return (
    <>
      <h3 id="pairing-heading">Pairing</h3>
      {status?.paired && (
        <div className="paired">
          {refused ? (
            <State tone="warn">AI apps can't use this Firefox profile while the Daemon refuses it.</State>
          ) : dataConsent ? (
            <State tone="ok">Paired. AI apps on this computer can use this Firefox profile.</State>
          ) : (
            <State tone="warn">Paired, but AI apps can't use this Firefox profile until you allow sharing.</State>
          )}
          <Button icon={Unplug} disabled={unpairing} onClick={unpair}>
            Un-pair
          </Button>
        </div>
      )}
      {status?.paired && !refused && !dataConsent && (
        <>
          <p>
            QuickBrownFox shares browsing activity and website content with the AI apps you use it with, not with its
            developer. They still need your OK for each site.
          </p>
          <Button
            icon={Share2}
            primary
            onClick={() => {
              askToShare();
              makeWayForPrompt();
            }}
          >
            Allow sharing
          </Button>
        </>
      )}
      {/* The code can only be checked by a Daemon that is there to check it. */}
      {status && !status.paired && status.connection === "connected" && (
        <form onSubmit={pair}>
          <p>Not paired. When your AI app first uses the browser, it shows a 6-digit code. Type it here.</p>
          {!dataConsent && (
            <p>
              Firefox then asks if QuickBrownFox may collect browsing activity and website content. It shares them with the AI
              apps you use it with, not with its developer.
            </p>
          )}
          <label htmlFor="code">Pairing code</label>
          <div className="row">
            <input
              id="code"
              ref={codeInput}
              className="code"
              name="code"
              inputMode="numeric"
              autoComplete="off"
              pattern="[0-9]{6}"
              maxLength={6}
              placeholder="123456"
              required
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
            <Button icon={Link} type="submit" primary>
              Pair
            </Button>
          </div>
        </form>
      )}
      <p role="status">{message}</p>
    </>
  );
}

/** The port field. The background page checks what the user typed, saves it and moves the link there. */
function Port({ status: { ports, portChosen } }: { status: LinkStatus }) {
  const port = portChosen ? String(ports[0]) : "";
  const [input, setInput] = useState("");
  const [message, setMessage] = useState("");
  const field = useRef<HTMLInputElement>(null);
  // Empty until the user chooses a port: the default ones need no choice, and it finds the right one by itself.
  useEffect(() => setInput(port), [port]);

  async function change(request: PopupRequest, done: string) {
    const result = await ask<PortResult>(request);
    setMessage(result.ok ? `${done} ${namePorts(result.ports)}.` : result.reason);
    if (!result.ok) field.current?.select();
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    void change({ type: "set-port", port: input }, "Saved. Looking on");
  }

  return (
    <>
      <h3>Daemon port</h3>
      <p>
        {portChosen
          ? "QuickBrownFox looks for the Daemon only on the port you saved. If your AI app names another one, go back to the default ports."
          : "Leave this empty: QuickBrownFox finds the Daemon by itself on its default ports. Save a port only if a message above asks for it, or if you set QUICKBROWNFOX_PORT in the app's MCP config. Then save the same one."}
      </p>
      <form onSubmit={save}>
        <label htmlFor="port">Port</label>
        <div className="row">
          <input
            id="port"
            ref={field}
            className="port"
            name="port"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Auto"
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
          <Button type="submit">Save port</Button>
          {portChosen && <Button onClick={() => change({ type: "reset-port" }, "Looking on")}>Use default ports</Button>}
        </div>
      </form>
      <p role="status">{message}</p>
    </>
  );
}
