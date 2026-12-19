# The extension opens a tab in place of a blocked window, unless the page needs that window back

Firefox's popup blocker stops any new tab or window a page asks for without user activation. An agent's click is a synthetic event (ADR 0001), so it gives none, and no WebExtension API can add it: `notifyUserGestureActivation` is for Firefox's own code, and the `popup` permission of a site is the user's alone.

So a page hook notes what each blocked window was for, and the extension opens it itself, as an agent tab, if an agent's action set it off and the page asks for no window back: a link or a GET form with a target, and `window.open` with `noopener`. As with a user's click, each action opens at most one, up to 5 seconds later, for the frame the agent acted in, those around it and those of its own origin inside it. An action that fails opens none. The policy checks the URL as it does for `goto`. This runs in the extension, not the Daemon, as it has to happen while the action does.

Any other `window.open`, a `rel=opener` link and a form that posts its data stay blocked, and the step says so. The user can allow pop-ups for the site in Firefox; the page then opens its windows itself, and sign-in popups work in full.

## Considered options

- **Open every `window.open` URL in a tab too.** Pages that only show something would work, but the page gets no window back, and the new page no `window.opener`. A sign-in popup would open, take the user's sign-in and then hang, with nothing to say why. Rejected for now: a blocked popup that says so is easier to recover from.
- **Imitate the window and its opener** with stand-in objects that pass messages through the extension. Rejected: the extension would vouch for message origins that pages trust for sign-in, and same-origin access would still fail.
- **Turn the popup blocker off.** An extension can't, and it would be off for the user's own tabs too.

## Consequences

- The new tab's page has no `window.opener`, even for a link with a named target, where Firefox would give it one. A link that names its window reuses the tab opened for that name, or replaces it if the link goes to another origin.
- The extension adds the `Referer` that Firefox would have sent, but `document.referrer` is empty there.
- A load the extension starts counts as the target's own: Firefox sends its `SameSite=Strict` cookies and says `Sec-Fetch-Site: same-origin`. The page chose the URL, so that would let a hostile page act as the user elsewhere through an agent's click. Only links to the page's own origin load that way. For the rest, the new tab's blank page starts the load, so another Site gets no Strict cookies, as from a user's click.
- Firefox still shows its "prevented this site from opening a pop-up window" bar in the agent tab, though the tab did open.
- Allowing pop-ups for a site in Firefox holds for the user's own tabs on it too.
- A link that a script clicks without adding it to the page is reported as blocked, with no URL: its click reaches no listener.
- A page that loaded before the page hooks were registered can't report its blocked windows until it is reloaded.
