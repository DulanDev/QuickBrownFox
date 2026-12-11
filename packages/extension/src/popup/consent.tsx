/**
 * The consent sections: agents' requests to read a Site, the Read any site
 * switch, the Sites agents may read, and the Blocked sites. Only the user
 * widens consent, here.
 */
import { useEffect, useRef, useState } from "react";
import { Check, Clock, Infinity as Always, Power } from "lucide-react";
import type { BlockResult, ConsentView, ReadAnySite as ReadAnyMode } from "../consent.ts";
import type { PopupRequest } from "../popup-messages.ts";
import { ask } from "./background.ts";
import { Button, Item, Section, State } from "./ui.tsx";

type Show = (view: ConsentView) => void;

/** Sends a change to the background page and shows the consent view it answers with. */
const change = (request: PopupRequest, show: Show) => void ask<ConsentView>(request).then(show);

export function Requests({ view, show }: { view: ConsentView; show: Show }) {
  if (view.pending.length === 0) return null;
  return (
    <Section id="requests" title="Requests" urgent>
      <ul className="list">
        {view.pending.map(({ site, apps }) => (
          <Item
            key={site}
            text={`${apps.join(", ")} asks to read ${site}`}
            actions={[
              { icon: Check, label: "Allow Read", name: `Allow Read for ${site}`, onClick: () => change({ type: "allow-read", site }, show), primary: true },
              { label: "Deny", name: `Deny ${site}`, onClick: () => change({ type: "deny", site }, show) },
            ]}
          />
        ))}
      </ul>
    </Section>
  );
}

const READ_ANY_TEXT: Record<ReadAnyMode, string> = {
  off: "Off. Agents ask before reading each new site. Turn it on to let agents work without you: they then read every site except your Blocked sites, so block your bank and email first.",
  "until-firefox-closes": "On until Firefox closes. Agents read every site except your Blocked sites, without asking.",
  always: "On. Agents read every site except your Blocked sites, without asking.",
};

export function ReadAnySite({ view, show }: { view: ConsentView; show: Show }) {
  const mode = view.readAnySite;
  // A pressed button stays disabled until the background page answers with a new view.
  const [busy, setBusy] = useState(false);
  useEffect(() => setBusy(false), [view]);
  const set = (to: ReadAnyMode) => {
    setBusy(true);
    change({ type: "read-any-site", mode: to }, show);
  };
  return (
    <Section id="read-any" title="Read any site">
      <State tone={mode === "off" ? "idle" : "warn"}>{READ_ANY_TEXT[mode]}</State>
      {mode === "off" ? (
        <div className="row">
          <Button icon={Clock} aria-label="Read any site until Firefox closes" disabled={busy} onClick={() => set("until-firefox-closes")}>
            Until Firefox closes
          </Button>
          <Button icon={Always} aria-label="Read any site always" disabled={busy} onClick={() => set("always")}>
            Always
          </Button>
        </div>
      ) : (
        <Button icon={Power} aria-label="Turn off Read any site" disabled={busy} onClick={() => set("off")}>
          Turn off
        </Button>
      )}
    </Section>
  );
}

export function Grants({ view, show }: { view: ConsentView; show: Show }) {
  return (
    <Section id="sites" title="Sites agents may read">
      <ul className="list">
        {view.grants.map(({ site }) => (
          <Item
            key={site}
            text={site}
            actions={[{ label: "Revoke", name: `Revoke ${site}`, onClick: () => change({ type: "revoke", site }, show) }]}
          />
        ))}
      </ul>
      {view.grants.length === 0 && (
        <p className="muted">None yet. When an agent asks to read a site, it shows up here for you to allow.</p>
      )}
    </Section>
  );
}

export function Blocked({ view, show }: { view: ConsentView; show: Show }) {
  const [input, setInput] = useState("");
  const [message, setMessage] = useState("");
  const field = useRef<HTMLInputElement>(null);

  async function block(event: React.FormEvent) {
    event.preventDefault();
    const result = await ask<BlockResult>({ type: "block", input });
    setMessage(result.ok ? `Blocked ${result.site}.` : result.reason);
    if (result.ok) {
      setInput("");
      show(await ask<ConsentView>({ type: "consent" }));
    } else {
      field.current?.select();
    }
  }

  return (
    <Section id="blocked" title="Blocked sites">
      <ul className="list">
        {view.blocked.map((site) => (
          <Item
            key={site}
            text={site}
            actions={[{ label: "Unblock", name: `Unblock ${site}`, onClick: () => change({ type: "unblock", site }, show) }]}
          />
        ))}
      </ul>
      {view.blocked.length === 0 && (
        <p className="muted">None. Agents can never read, open or act on a site you block here.</p>
      )}
      <form onSubmit={block}>
        <label htmlFor="block-input">Block a site</label>
        <div className="row">
          <input
            id="block-input"
            ref={field}
            className="site"
            name="site"
            autoComplete="off"
            placeholder="example.com"
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
          <Button type="submit">
            Block
          </Button>
        </div>
      </form>
      <p role="status">{message}</p>
    </Section>
  );
}
