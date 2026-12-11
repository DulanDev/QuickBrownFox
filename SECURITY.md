# Security policy

QuickBrownFox lets AI agents read and act on pages in your own browser, with your sign-ins. A security bug here can expose real accounts, so please report it privately.

## Reporting a vulnerability

**Don't open a public issue.** Report it privately through GitHub instead:

1. Open the repository's **Security** tab.
2. Click **Report a vulnerability**.
3. Describe the problem, the version or commit, and the steps to reproduce it. A proof of concept helps.

You'll get a reply within 7 days. Once the bug is confirmed, we'll agree on a fix and a disclosure date with you, and credit you in the advisory unless you'd rather not be named.

## Supported versions

QuickBrownFox is an early preview. Only the latest release, or the `main` branch until there is one, gets security fixes.

| Version | Supported |
| --- | --- |
| latest 0.x | Yes |
| older | No |

## What counts

The extension enforces its safety rules whatever the Daemon or an agent asks. Most of them are in the README's [You stay in control](README.md#you-stay-in-control) section. A way around any of them is a vulnerability. For example:

- A process that isn't the paired Daemon gets the extension to accept a message, or someone pairs without typing the code into the popup.
- An agent reads a site without consent, or reads a Blocked site.
- An agent or the Daemon widens consent, which only the user may do in the popup.
- An agent clicks, types or otherwise acts in one of your own tabs rather than an agent tab.
- QuickBrownFox acts on an `about:` page, an extension page or the add-ons store.
- The Stop button fails to halt a session.
- A call is missing from the audit log, or is logged under the wrong session.
- Typed text, such as a password given to `fill`, shows up in output or in the log.
- `eval` runs before the user has turned it on.
- The Daemon listens beyond loopback, or a web page can reach it.
- Data leaves the computer.

## What doesn't count

- An action you allowed: an agent reading a site you gave it consent for, or any site while *Read any site* is on.
- Prompt injection that leads an agent to misuse access you already gave it. That's a risk of every browser agent. Report it if it gets the agent past one of the rules above.
- Attacks that need control of your user account, your Firefox profile or the Daemon's home folder (`~/.quickbrownfox`).
- Bugs in Firefox, Node.js or an AI app. Please report those to their own projects.
