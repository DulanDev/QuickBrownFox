# You stay in control

The full list of rules. The [README](../README.md#the-fox-knocks-first) has the short version.

The extension enforces these rules, whatever the Daemon or an agent asks:

- **Pairing.** The extension talks only to the Daemon you paired it with, and refuses any message that is not correctly signed.
- **Data consent.** Nothing about your tabs or pages is shared until you accept Firefox's prompt when you pair. You can take that back in `about:addons`.
- **Per-site consent.** Agents read a site's pages only after you allow that site in the popup. You can instead turn on *Read any site*, until Firefox closes or always. Only you can widen consent, in the popup.
- **Interact consent.** Acting on a site needs its own permission, for one session or always. *Read any site* never gives it.
- **Interaction switch.** *Turn off interaction* in the popup, and agents can't click, type or otherwise act on any site, and don't ask to. They can still open pages, and read the sites you allow. It stays off, through restarts too, until you turn it on again. An action or download that has already started finishes: to halt everything, use Stop.
- **Read-only sites.** Agents can never act on a site you make read-only, or on its subdomains, and don't ask to. Press *Never* on a request, *Make read-only* next to a site, or type the site under *Read-only sites*. It lasts until you press *Lift*, even if you block and unblock the site in between. Reading it still needs your Read consent.
- **Paused, not lost.** While interaction is off or a site is read-only, the popup shows your Interact consent there as paused. It counts again afterwards.
- **What opening a page can do.** Agents can still open addresses, go back and forward, and reload, with interaction off and on Read-only sites. An address that does something when it loads, such as a sign-out link, still does it. Block a site to rule that out.
- **Dialog answers.** An answer an agent set for a page's next dialog is taken back when you turn interaction off, make the site read-only, block it or revoke Interact consent there.
- **Waiting for your answer.** When an agent needs a site you have not allowed, its step waits up to 45 seconds for you to answer in the popup, then goes on. If you leave agents to work alone, press *Don't wait* in the popup, and such steps fail at once.
- **Stop.** *Stop all agents* in the popup halts every session at once, until you press Resume.
- **Blocked sites.** Sites you block are off limits, even under *Read any site*.
- **Agent tabs.** Agents open their own tabs, in a tab group named after the AI app. They may read your own tabs, with consent, but never act on them.
- **Tabs left open.** When a session ends, its tabs stay open. The popup lists those groups under *Tabs agents left open*, and *Close* closes the tabs agents opened. A tab you put in the group stays open. The list starts empty after Firefox or the extension restarts: close older groups in the tab strip.
- **Scripts.** `eval` is off until you turn it on in the popup.
- **Off-limits pages.** QuickBrownFox works only on `http(s)` pages. It never touches `about:` pages, extension pages or the add-ons store.
- **Audit log.** Every call is recorded with the app and session that made it. You can view the log from the popup. Calls in private windows are logged too, but never saved: they are gone once Firefox or the extension restarts.
- **Local link.** The extension sends data only to the Daemon on your computer, over loopback. The Daemon gives your AI app what its agent asks for, and that app may send it to its AI provider. QuickBrownFox has no servers or analytics of its own.

The Daemon adds two more:

- **Typed text.** What an agent types is kept out of QuickBrownFox's own step lines, errors and audit log.
- **Uploads.** Agents can upload files only from folders you list. None are allowed at first.
