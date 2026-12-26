# QuickBrownFox

QuickBrownFox lets AI apps read and interact with pages in the user's own Firefox, under the user's control.

## Who acts

**App**:
An AI application (such as Claude Code or Claude Desktop) that uses QuickBrownFox, identified by the name it reports when it connects.
_Avoid_: client, host, agent (when the program is meant)

**Session**:
One connection from an App. It has its own current tab and refs, and owns its App's agent tab group.
_Avoid_: connection, client

**Daemon**:
The single per-user process that all Apps' sessions share and that the extension connects to.
_Avoid_: server, backend

## Tabs

**Agent tab**:
A tab inside a Session's agent tab group: one the Session opened, or one opened from another agent tab. The only kind of tab an agent may interact with. Moving it out of the group makes it a user tab.
_Avoid_: bot tab, automation tab

**User tab**:
Any tab the user opened themselves. An agent may read it (with Read consent) but never interact with it.

**Taken over**:
What an agent tab is once the user moves it out of the agent tab group: a user tab again, at once. Acting on it fails with `TAKEN_OVER`, "taken over by the user".

**Agent tab group**:
The tab group holding one Session's agent tabs, titled "QBF - " and its App's name, as in "QBF - claude-code". While a group already has that title, a new Session's group is numbered, as in "QBF - claude-code (2)". A new Session of the same App adopts a group that no live Session owns, if the extension made that group since it started: never a group the user made.

**Leftover group**:
An agent tab group that no live Session owns. It stays open until the user closes it, in the popup or the tab strip, or a new Session of the same App adopts it. The popup lists those the extension made since it started (ADR 0014), while a tab that an agent opened is left in them. After the link to the Daemon drops, a group is listed only once its Session is known to have ended. Closing one there closes the tabs agents opened and moves out those the user put in it or opened from such a tab.
_Avoid_: orphaned group, abandoned tabs

**Blocked popup**:
A new tab or window that a page asked for and Firefox's popup blocker stopped. After an agent's action the extension may open an agent tab in its place (ADR 0008); otherwise the step reports it.
_Avoid_: popup on its own (that is QuickBrownFox's own, in the toolbar)

## Pages

**Snapshot**:
A compact, indented outline of a page's accessible elements (role, name, value), each actionable element tagged with its Ref. A scoped Snapshot (`snapshot <target>`) outlines one element's subtree only, starting with that element's own line, with the same Refs.
_Avoid_: DOM dump, page tree, aria tree

**Ref**:
A short name (such as `e12`) for one element in one loaded document. The same element keeps the same Ref across snapshots, and navigating away ends every Ref of that document. Each frame is a document of its own, so a Ref from an iframe starts with the frame's number, as in `f1e3`, and a frame that navigates or reloads ends only its own Refs.
_Avoid_: id, handle, element id

**Target**:
How a command names an element: by Ref, by locator, or by CSS selector. A target that must name one element fails when it matches none or several.
_Avoid_: selector (when a Ref or locator is meant)

**Locator**:
A target that names elements the way a person would: by ARIA role and accessible name, label, text or placeholder, as in `getByRole('button', {name: 'Go'})`. Roles and names are the Snapshot's own.

## Control

**Site**:
A registrable domain (such as `github.com`) together with all its subdomains. Consent is given per Site.
_Avoid_: domain, host, origin

**Data consent**:
The user's agreement, in Firefox's own prompt when they pair, that the extension may share browsing activity and website content with Apps. Without it every agent call is refused. Read and Interact consent come on top of it. Firefox keeps it, and the user can take it back in `about:addons`.
_Avoid_: data permission, telemetry consent

**Read consent**:
The user's per-Site permission for agents to read pages on that Site: text, snapshots, screenshots, and the titles and URLs of user tabs. It lasts until revoked.

**Read any site**:
The user's switch that gives Read consent for every Site except Blocked sites, until Firefox closes or always (ADR 0005).
_Avoid_: global consent, allow all

**Interact consent**:
The user's per-site permission for agents to act on pages on that site: click, type, fill and so on. It implies Read consent. It lasts until revoked, or only for one Session if the user chooses so.
_Avoid_: write consent, action permission

**Interaction**:
The user's switch for whether agents may act on pages at all. While it is off, no Interact consent counts, on any Site, and none is asked for; reading is as before. It stays off until the user turns it on again, and the grants underneath then count again (ADR 0015).
_Avoid_: read-only mode, pause (Stop halts reading too)

**Consent request**:
What a step raises when it lacks Read or Interact consent: the popup shows it, with Allow and Deny, and the badge counts it. The step waits for the answer for a limited time, unless the user turned waiting off (ADR 0011). The request stays after the step has given up.
_Avoid_: prompt, permission dialog

**Blocked site**:
A Site the user has ruled out: consent for it can never be granted.
_Avoid_: deny list entry, blacklist

**Read-only site**:
A Site the user has ruled out for acting: agents can never interact with it, whatever Interact consent it has, and never ask to. It gives no Read consent. It lasts until the user lifts it, also through a time as a Blocked site (ADR 0015).
_Avoid_: protected site, locked site, blocked site (which can't be read either)

**Audit log**:
The extension's record of every call an agent made: when, which App and Session, what command, which Site, and the result. Calls in private windows are logged but never saved, so a restart of Firefox or the extension forgets them.
_Avoid_: history (that is the browser's), activity log

**Stop**:
The user's switch that fails every in-flight step and refuses every later call, for all Sessions, until they press Resume. It closes nothing.
_Avoid_: kill switch, pause

**Pairing**:
The one-time exchange that lets the extension trust the Daemon on this computer and Firefox profile. The Daemon makes a short code, and the user types it into the extension's popup. One Firefox profile is paired at a time: while it is not connected, a code typed in another profile replaces its Pairing (ADR 0009).
_Avoid_: secret setup, handshake
