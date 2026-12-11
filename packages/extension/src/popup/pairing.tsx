/** The Connection group: how the link to the Daemon stands, then Pairing: the code, or Un-pair. */
import { useRef, useState } from "react";
import { Link, Unplug } from "lucide-react";
import type { LinkStatus, PairResult } from "../daemon-link.ts";
import { ask } from "./background.ts";
import { Button, Section, State } from "./ui.tsx";

export function Connection({ status }: { status?: LinkStatus }) {
  return (
    <Section id="connection" title="Connection">
      {!status ? (
        <State tone="idle">Looking for the QuickBrownFox Daemon…</State>
      ) : status.connection === "connected" ? (
        <State tone="ok">Connected to the QuickBrownFox Daemon on port {status.port}.</State>
      ) : status.connection === "refused" ? (
        <State tone="warn">Refused by the QuickBrownFox Daemon.</State>
      ) : (
        <State tone="idle">
          Not connected. Waiting for the QuickBrownFox Daemon on port {status.port}. It starts when an AI app uses
          QuickBrownFox.
        </State>
      )}
      {status?.notice && <p className="notice">{status.notice}</p>}
      <Pairing status={status} />
    </Section>
  );
}

function Pairing({ status }: { status?: LinkStatus }) {
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [unpairing, setUnpairing] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);

  async function pair(event: React.FormEvent) {
    event.preventDefault();
    setMessage("Checking…");
    const result = await ask<PairResult>({ type: "pair", code });
    setMessage(result.ok ? "Paired." : result.reason);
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
          <State tone="ok">Paired. AI apps on this computer can use this Firefox profile.</State>
          <Button icon={Unplug} disabled={unpairing} onClick={unpair}>
            Un-pair
          </Button>
        </div>
      )}
      {/* The code can only be checked by a Daemon that is there to check it. */}
      {status && !status.paired && status.connection === "connected" && (
        <form onSubmit={pair}>
          <p>Not paired. When your AI app first uses the browser, it shows a 6-digit code. Type it here.</p>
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
