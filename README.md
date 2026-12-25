<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-banner-dark.png">
    <img src="docs/assets/readme-banner.png" width="75%" alt="QuickBrownFox: the quick brown fox clicks over the lazy DOM. An MCP server and extension that lets AI apps read and act in your real browser.">
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@dulanh/quickbrownfox"><img src="https://img.shields.io/npm/v/@dulanh/quickbrownfox?style=flat-square&color=E8501A&label=npm" alt="npm"></a>
  <a href="https://addons.mozilla.org/firefox/addon/quickbrownfox-mcp/"><img src="https://img.shields.io/amo/v/quickbrownfox-mcp?style=flat-square&color=E8501A&label=firefox%20add-on" alt="Firefox add-on"></a>
  <img src="https://img.shields.io/badge/firefox-142%2B-2B1A0E?style=flat-square" alt="Firefox 142 or later">
  <img src="https://img.shields.io/badge/license-MIT-2B1A0E?style=flat-square" alt="MIT license">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png">
    <img src="docs/assets/hero.png" width="880" alt="Your agent gets a browser. Yours. A Firefox window with your own tabs, Inbox and Team docs, and a tab group named Claude Code. In it, the agent fills in the email field of a sign-up form with fill e4, then clicks e13.">
  </picture>
</p>

Your agent wants a browser. Not a fresh, empty one that has never heard of you: yours, with your sign-ins and the forty tabs you will read one day.

Letting it in is letting a fox into the henhouse. QuickBrownFox is the fox that knocks. It reads a site only after you say so, and clicks only after you say so again. It works in its own tabs and leaves yours alone. Press Stop, and every agent stops.

QuickBrownFox is an [MCP](https://modelcontextprotocol.io) server and a Firefox extension. It works with Claude Code, Claude Desktop, OpenCode, GitHub Copilot and any other app that speaks MCP.

> **Early preview.** Agents can read pages, click, type, fill in forms, take screenshots, and upload and download files, each within the consent you give.

## Install

You need Node.js 20 or later and Firefox 142 or later.

**1. Add the MCP server to your AI apps:**

```bash
npx @dulanh/quickbrownfox setup
```

This finds Claude Code, Claude Desktop, OpenCode, GitHub Copilot CLI and GitHub Copilot in VS Code. It shows the change for each one and makes it only after you say yes. Then restart those apps.

**2. Install [QuickBrownFox from addons.mozilla.org](https://addons.mozilla.org/firefox/addon/quickbrownfox-mcp/).** Firefox keeps it up to date.

**3. Pair.** The first time an agent uses the browser, the call fails with a short Pairing code. Click the QuickBrownFox button in the Firefox toolbar and type the code into the popup. When Firefox asks if QuickBrownFox may collect browsing activity and website content, allow it, so that the extension can pass them to your AI app. You pair once per Firefox profile.

That's it. The fox is in.

Something not working? This checks each step in order and says what to fix:

```bash
npx @dulanh/quickbrownfox doctor
```

To add the server to an app by hand, see [docs/install.md](docs/install.md).

## One tool, a little language

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/one-tool-dark.png">
    <img src="docs/assets/one-tool.png" width="880" alt="Most browser MCPs hand your agent a drawer of tools. QuickBrownFox hands it one. The agent sends four lines in one call: goto, snapshot -i, fill e4 with an email address, click e13. It gets back the page title, an outline of the form with a Ref on each field, and a check mark for each step. The fill step doesn't repeat the email address.">
  </picture>
</p>

The MCP server has one tool, `browser`, and it takes command lines. One call can hold many of them. They run in order, and the call stops at the first error, so the agent always knows where it got to.

`snapshot` outlines the page and gives each element the agent can act on a Ref, such as `e12`. Commands take a Ref, a locator such as `getByRole('button', {name: 'Go'})`, or a CSS selector. There are commands to move around (`goto`, `back`, `tab`), to read (`snapshot`, `find`, `get markdown`, `screenshot`, `console`, `requests`), and to act (`click`, `fill`, `type`, `press`, `select`, `drag`, `upload`, `download`).

The agent can run `help` for the list. You can read [docs/commands.md](docs/commands.md).

## Small snapshots

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sizes-dark.png">
    <img src="docs/assets/sizes.png" width="880" alt="135,000 characters of Wikipedia, 15,000 for your agent. On one Wikipedia article: raw HTML 134,840 characters, get markdown 20,111, snapshot -i 15,252 with 407 things to click, get text 12,581.">
  </picture>
</p>

An agent reads with its context window, and every character it reads costs time and money. `snapshot -i` keeps only what the agent can act on, and `get markdown` only the part of the page that matters. Output is capped, and a long text comes in parts, with the command for the next part at the end. One page never floods the context.

## The fox knocks first

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/knocks-dark.png">
    <img src="docs/assets/knocks.png" width="880" alt="Letting an agent into your browser is letting a fox into the henhouse. This one knocks. Four levels: Blocked sites are never read, opened or touched. Read-only sites are never acted on, and reading them still needs consent. Read lets agents read a site's pages. Interact lets them click and type there, in their own tabs only. Next to them: a fill step that failed with no Interact consent, the popup's request with This session, Always, Never and Deny, and the Stop all agents button.">
  </picture>
</p>

The extension enforces the rules, whatever the Daemon or an agent asks:

- **Read** needs your yes for each site, or *Read any site*, which you turn on in the popup.
- **Interact** needs a second yes, for one session or always. *Read any site* never gives it.
- **Read-only sites** may be read, with your consent, but never acted on. Agents don't even ask. Press *Never* on a request, or add the site in the popup.
- **Turn off interaction** in the popup, and agents can only open pages and read, on every site, until you turn it on again.
- **Blocked sites** are off limits, even under *Read any site*. Block your bank and your email first.
- **Agent tabs only.** Agents may read your own tabs, with consent, but act only in tabs they opened.
- **Stop all agents** in the popup halts every session at once.
- **Typed text** stays out of QuickBrownFox's own step lines, errors and audit log.

Only you widen consent, and only in the popup. When an agent needs a site you haven't allowed, its step waits up to 45 seconds for your answer. If you leave agents to work alone, press *Don't wait* and such steps fail at once. All the rules are in [docs/safety.md](docs/safety.md).

## Several apps, one Firefox

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tabs-dark.png">
    <img src="docs/assets/tabs.png" width="880" alt="Three AI apps, one Firefox, nobody touches your tabs. A tab strip with your own tabs, Inbox and Bank, then three tab groups: Claude Code, Copilot and OpenCode. Agents may read your tabs with your consent but never act on them. Agent tabs are grouped and named after the app.">
  </picture>
</p>

Every AI app on your computer shares one Daemon, so Claude Code can work in one tab group while Copilot works in the next. Each session has its own current tab and its own Refs. When a session ends, its tabs stay open: the popup lists them under *Tabs agents left open*, and *Close* closes them.

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/how-it-works-dark.png">
    <img src="docs/assets/how-it-works.png" width="880" alt="The Daemon does the thinking, the extension has the last word. Each AI app runs a thin forwarder that connects to one Daemon per user. The Daemon parses command lines, resolves targets and Refs, caps output and keeps one session per app. It talks to the Firefox extension over a signed loopback connection. The extension holds the policy: Pairing, consent, Blocked sites, agent tabs, the Stop button and the audit log, plus a content engine in every frame.">
  </picture>
</p>

Each AI app starts `quickbrownfox` as an MCP server: a thin forwarder that starts one shared Daemon in the background. The extension connects to that Daemon over loopback, and trusts it only after you pair them. [AGENTS.md](AGENTS.md) has the architecture, and [docs/adr](docs/adr) the decisions behind it.

## FAQ

**Why Firefox?**
Chrome already has plenty of these. Firefox also has APIs that help: it can screenshot a tab you aren't looking at, and read response bodies without a debugger. And some of us never left.

**Can it read my bank?**
Only if you let it. Block the site in the popup, and no agent can open it, read it or touch it, even with *Read any site* on. If it may look but not touch, make the site read-only instead.

**Does it see my passwords?**
No. Password, card number, security code and one-time code fields never give their values to an agent: not in snapshots, not in page text, not through `get value`. And what an agent types stays out of QuickBrownFox's own step lines, errors and audit log.

**Can a website tell it's not me?**
Sometimes. Firefox gives extensions no way to send trusted input events, so a page that insists on them may ignore the fox. Most pages don't check.

**Does it phone home?**
QuickBrownFox has no servers or analytics. The extension sends data only to the Daemon on your computer, and the Daemon gives your AI app what its agent asks for. That app may send it on to its AI provider, so check what yours does.

**Does it work with another port, or alongside Browser Control MCP?**
Yes. See [docs/configuration.md](docs/configuration.md).

**Why the name?**
"The quick brown fox jumps over the lazy dog" uses every letter of the alphabet. QuickBrownFox types every letter too, and keeps them out of its own log.

## Roadmap

- [x] **Foundations.** The shared Daemon, Pairing, the `browser` tool, tabs and history, Read consent, Blocked sites and the audit log. Several AI apps can use one Firefox at once.
- [x] **Read the page.** Accessibility snapshots with Refs, `find`, locators, and pages with iframes and shadow DOM.
- [x] **Interact.** `click`, `hover`, `fill`, `type`, `press`, `select`, `check`, `scroll` and `wait`, with Interact consent, the Stop button and redaction of typed text.
- [x] **Power features.** `screenshot`, `eval` (off until you turn it on), dialogs, console and network requests, `upload`, `download` and `drag`.
- [ ] **Polish and release.** A redesigned popup and audit log viewer. `npx @dulanh/quickbrownfox setup` adds QuickBrownFox to your AI apps, and the [listing on addons.mozilla.org](https://addons.mozilla.org/firefox/addon/quickbrownfox-mcp/) is live.

## Contributing

To build from source, run the tests or work on the extension, see [CONTRIBUTING.md](CONTRIBUTING.md). [GLOSSARY.md](GLOSSARY.md) has the terms, and [SECURITY.md](SECURITY.md) says how to report a security problem.

## License

[MIT](LICENSE), except `e2e/fixtures/snapshot/wikipedia.html`. That test page is a copy of a Wikipedia article, text by its contributors, under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The file names its source.

Firefox is a trademark of the Mozilla Foundation. QuickBrownFox is not made or endorsed by Mozilla.
