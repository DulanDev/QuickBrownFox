# Other add-ons' elements are read as the page's own

Other add-ons draw inside pages. Password managers put menus with account names beside login forms, often in a closed shadow root to keep them from the page. QuickBrownFox reads closed shadow roots, so an agent with Read consent sees such a menu, and one with Interact consent can click it in an agent tab. We keep it so: reading is not restricted, because a user may need to give an agent full access to a page. The user's control stays consent per Site and Blocked sites, and `SECURITY.md` states the limit.

Firefox gives no reliable way to leave out only the other add-on's part. It keeps no record of which script made an element or attached a shadow root: `openOrClosedShadowRoot` holds back only the roots of Firefox's own widgets. A menu in a frame of the add-on's own page is not read, as QuickBrownFox never reads `moz-extension:` pages.

## Considered options

- **Leave out every closed shadow root.** Simple, and it hides the menus that use one. Rejected: agents would lose the page's own closed roots, which web-component sites use, and menus made of plain elements or open roots would still show.
- **Leave out closed roots the page was not seen making**, by wrapping the page's `attachShadow` before its scripts run. Rejected: roots declared in HTML, cloned, or made through another frame look the same as an add-on's, so it loses page content, and a page could use that to hide things from the agent.
- **A setting for closed roots.** Rejected: consent and Blocked sites already say what an agent may read, and this would be one more switch that protects only against some menus.
