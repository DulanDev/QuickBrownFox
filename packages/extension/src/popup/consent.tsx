/**
 * The consent sections: agents' requests to read or act on a Site, the Read
 * any site switch, the Interaction switch, whether steps wait for an answer, the Sites agents may read, the Sites agents may act on,
 * and the Blocked sites. Only the user widens consent, here.
 */
import { useEffect, useRef, useState } from "react";
import { Check, Clock, Infinity as Always, MousePointerClick, Power } from "lucide-react";
import { CONSENT_WAIT_MS } from "@quickbrownfox/protocol";
import type { BlockResult, ConsentView, ReadAnySite as ReadAnyMode } from "../consent.ts";
import type { SessionOwner } from "../policy.ts";
import type { PopupRequest } from "../popup-messages.ts";
import { ask } from "./background.ts";
import { Button, Item, Section, State, shortSession } from "./ui.tsx";

type Show = (view: ConsentView) => void;

/** Sends a change to the background page and shows the consent view it answers with. */
const change = (request: PopupRequest, show: Show) => void ask<ConsentView>(request).then(show);

export function Requests({ view, show }: { view: ConsentView; show: Show }) {
  // While Interaction is off, a Read request offers Read alone.
  const offersInteract = (sessions: SessionOwner[]) => view.interaction && sessions.length > 0;
  if (view.pending.length === 0) return null;
  return (
    <Section id="requests" title="Requests" urgent>
      <ul className="list">
        {view.pending.map(({ site, level, apps, sessions }) =>
          level === "read" ? (
            <Item
              key={`read ${site}`}
              text={`${apps.join(", ")} asks to read ${site}`}
              note={offersInteract(sessions) ? interactNote(sessions) : undefined}
              actions={[
                { icon: Check, label: "Allow Read", name: `Allow Read for ${site}`, onClick: () => change({ type: "allow-read", site }, show), primary: true },
                // "This session" covers the Sessions that wait: with none left, it would cover nobody.
                ...(offersInteract(sessions)
                  ? [
                      {
                        label: "Allow Interact",
                        name: `Allow Interact and Read this session for ${site}`,
                        onClick: () => change({ type: "allow-interact", site, duration: "session", shown: ids(sessions) }, show),
                      },
                    ]
                  : []),
                { label: "Deny", name: `Deny ${site}`, onClick: () => change({ type: "deny", site }, show) },
              ]}
            />
          ) : (
            <Item
              key={`interact ${site}`}
              text={`${askers(sessions)} asks to interact with ${site}. Allow Interact:`}
              actions={[
                {
                  icon: MousePointerClick,
                  label: "This session",
                  name: `Allow Interact this session for ${site}`,
                  onClick: () => change({ type: "allow-interact", site, duration: "session", shown: ids(sessions) }, show),
                  primary: true,
                },
                { label: "Always", name: `Allow Interact always for ${site}`, onClick: () => change({ type: "allow-interact", site, duration: "always" }, show) },
                { label: "Deny", name: `Deny Interact for ${site}`, onClick: () => change({ type: "deny", site, level: "interact" }, show) },
              ]}
            />
          ),
        )}
      </ul>
    </Section>
  );
}

/** The Sessions a "this session" answer covers: those the request names when the user presses. */
const ids = (sessions: SessionOwner[]) => sessions.map(({ id }) => id);

/** What Allow Interact on a Read request gives, to which Sessions and for how long. */
function interactNote(sessions: SessionOwner[]): string {
  const until = sessions.length === 1 ? "its session ends" : "their sessions end";
  return `Allow Interact lets ${askers(sessions)} read, click, type and otherwise act there, until ${until}.`;
}

/**
 * Who waits on a request: each App, and each Session's short id where one
 * App has several, so the user sees every Session a "this session" answer covers.
 */
function askers(sessions: SessionOwner[]): string {
  const several = (app: string) => sessions.filter((s) => s.app === app).length > 1;
  return sessions.map(({ id, app }) => (several(app) ? `${app} (${shortSession(id)})` : app)).join(", ");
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

/** Whether agents may act on pages at all (the default), where they have Interact consent, or only read them (ADR 0015). */
export function Interaction({ view, show }: { view: ConsentView; show: Show }) {
  // A pressed button stays disabled until the background page answers with a new view.
  const [busy, setBusy] = useState(false);
  useEffect(() => setBusy(false), [view]);
  const set = (on: boolean) => {
    setBusy(true);
    change({ type: "set-interaction", on }, show);
  };
  return (
    <Section id="interaction" title="Interaction">
      <State tone="idle">
        {view.interaction
          ? "On. Agents may click, type and otherwise act on the sites where you allow it."
          : "Off. Agents can't click, type or otherwise act on any site, and don't ask to. They can still open pages, and read the sites you allow."}
      </State>
      <Button icon={view.interaction ? Power : MousePointerClick} disabled={busy} onClick={() => set(!view.interaction)}>
        {view.interaction ? "Turn off interaction" : "Turn on interaction"}
      </Button>
    </Section>
  );
}

/** Whether a step on a Site without consent waits for the user's answer (the default), or fails at once. */
export function Waiting({ view, show }: { view: ConsentView; show: Show }) {
  // A pressed button stays disabled until the background page answers with a new view.
  const [busy, setBusy] = useState(false);
  useEffect(() => setBusy(false), [view]);
  const set = (on: boolean) => {
    setBusy(true);
    change({ type: "set-waits", on }, show);
  };
  return (
    <Section id="waiting" title="Waiting for your answer">
      <State tone="idle">
        {view.waits
          ? `On. On a site you have not allowed yet, an agent waits up to ${CONSENT_WAIT_MS / 1000} seconds for you to answer here, then goes on.`
          : "Off. On a site you have not allowed yet, an agent's step fails at once, which suits agents that work without you. Its request still shows here."}
      </State>
      <Button icon={view.waits ? Power : Clock} disabled={busy} onClick={() => set(!view.waits)}>
        {view.waits ? "Don't wait" : "Wait for me"}
      </Button>
    </Section>
  );
}

export function Grants({ view, show }: { view: ConsentView; show: Show }) {
  const read = view.grants.filter((g) => g.level === "read");
  return (
    <Section id="sites" title="Sites agents may read">
      <ul className="list">
        {read.map(({ site }) => (
          <Item
            key={site}
            text={site}
            actions={[{ label: "Revoke", name: `Revoke ${site}`, onClick: () => change({ type: "revoke", site }, show) }]}
          />
        ))}
      </ul>
      {read.length === 0 && (
        <p className="muted">None yet. When an agent asks to read a site, it shows up here for you to allow.</p>
      )}
    </Section>
  );
}

/** The Interact grants, each with how long it lasts, and "paused" while Interaction is off. Agents may also read these Sites. */
export function InteractGrants({ view, show }: { view: ConsentView; show: Show }) {
  const grants = view.grants.flatMap((g) => (g.level === "interact" ? [g] : []));
  const paused = view.interaction ? "" : " · paused";
  return (
    <Section id="interact" title="Sites agents may act on">
      <ul className="list">
        {grants.map(({ site, session }) => (
          <Item
            key={`${site} ${session?.id ?? ""}`}
            text={`${site} · ${session ? `this session of ${session.app} (${shortSession(session.id)})` : "always"}${paused}`}
            actions={[
              {
                label: "Revoke",
                name: session ? `Revoke Interact for ${site}, session ${shortSession(session.id)}` : `Revoke Interact for ${site}`,
                onClick: () => change({ type: "revoke", site, level: "interact", ...(session ? { session: session.id } : {}) }, show),
              },
            ]}
          />
        ))}
      </ul>
      {grants.length === 0 && (
        <p className="muted">
          {view.interaction
            ? "None. When an agent asks to click or type on a site, you can allow it for that session or always."
            : "None. Agents can't ask to click or type on a site while interaction is off."}
        </p>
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
