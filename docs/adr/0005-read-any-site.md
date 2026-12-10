# The user can let agents read any Site

Read consent is per Site, so an agent that visits a new Site stops until the user clicks Allow Read in the popup. That rules out unattended automation. So the popup also has a **Read any site** switch: while it is on, agents read every Site without asking, except Blocked sites and the pages QuickBrownFox never opens. The user turns it on either **until Firefox closes** (kept in memory only) or **always** (kept in storage), and turns it off at any time. Per-Site grants are kept underneath and apply again when it is off.

Only the user turns it on, in the popup, as with every other consent. Nothing an agent or the Daemon sends can turn it on, so a page that injects instructions into an agent cannot widen its own access. While it is on, the toolbar badge shows it, and every call is still written to the audit log.

It covers Read only. Interact consent, when it comes, gets its own decision: acting on pages is riskier than reading them.

## Considered options

- **A grant per App or Session** ("Claude Code may read any Site this session"). Narrower, but every new Session still needs the user, so it does not solve unattended runs.
- **Agent tabs read freely, user tabs need consent.** Rejected: agent tabs share the user's cookies, so an agent could open the user's signed-in mail or bank in an agent tab and read it with no consent at all.
