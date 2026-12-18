<p align="center">
  <img src="docs/assets/readme-banner.png" alt="QuickBrownFox – AI browser control for Firefox" width="75%">
</p>

# QuickBrownFox – AI browser control for Firefox

QuickBrownFox is an [MCP](https://modelcontextprotocol.io) server and a browser extension that let AI apps, such as Claude Code or Claude Desktop, read pages in **your own Firefox**, with your sign-ins and tabs, under your control.

> **Early preview (0.1).** Agents can open pages, move between them, read text, take accessibility snapshots and screenshots, list tabs and click, under the user's Interact consent. Typing and filling are planned next.

## Install

You need Node.js 20 or later and Firefox 142 or later.

### 1. Install the extension

Install [QuickBrownFox from addons.mozilla.org](https://addons.mozilla.org/firefox/addon/quickbrownfox-mcp/). Firefox keeps it up to date.

### 2. Add the MCP server to your AI app

The MCP server is the [`@dulanh/quickbrownfox`](https://www.npmjs.com/package/@dulanh/quickbrownfox) package on npm. Your AI app runs it with `npx`, so there is nothing else to install.

For Claude Code:

```bash
claude mcp add quickbrownfox -- npx -y @dulanh/quickbrownfox
```

For apps configured by JSON (such as Claude Desktop):

```json
{
  "mcpServers": {
    "quickbrownfox": {
      "command": "npx",
      "args": ["-y", "@dulanh/quickbrownfox"]
    }
  }
}
```

For OpenCode:

```bash
opencode mcp add quickbrownfox -- npx -y @dulanh/quickbrownfox
```

Or add it to `opencode.jsonc` yourself:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "quickbrownfox": {
        "type": "local",
        "command": ["npx", "-y", "@dulanh/quickbrownfox"]
      }
    }
  }
}
```

For GitHub Copilot CLI:

```bash
copilot mcp add quickbrownfox -- npx -y @dulanh/quickbrownfox
```

For GitHub Copilot in VS Code, add it to `~/.copilot/mcp-config.json` for every workspace (the Copilot CLI reads this file too), or to `.mcp.json` at the root of one workspace:

```json
{
  "mcpServers": {
    "quickbrownfox": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@dulanh/quickbrownfox"],
      "tools": ["*"]
    }
  }
}
```

### 3. Pair

The first time an agent uses the browser, the call fails with a short Pairing code. Click the QuickBrownFox button in the Firefox toolbar and type the code into the popup. Pairing is done once per computer and Firefox profile.

## Commands

| Command | What it does |
| --- | --- |
| `goto <url>` | Open a URL in the session's agent tab and wait for it to load |
| `back`, `forward`, `reload` | Move in the current tab's history |
| `get url\|title\|text` | Read the current tab's URL, title or visible text |
| `get text\|value <target>`, `get count <target>` | Read one element's text or a field's value, or count the elements a target matches |
| `snapshot [<target>] [-i] [--depth <n>]` | Outline the page's accessible elements, or one element's part of the page, with a Ref (such as `e12`) on each element you can act on |
| `find "<text>"` | List the visible elements whose name or text contains the text, as snapshot lines with Refs |
| `click <target>` | Scroll an element into view and click it, in the session's own agent tabs, under the user's Interact consent for the Site |
| `tab list`, `tab select <id>` | List the tabs, or choose the one later commands read |
| `status` | Check that the extension is connected |
| `help [command]` | List the commands, or show how to use one |

One call can hold several commands, one per line. They run in order, and the call stops at the first error.

A `<target>` names an element by its Ref from a snapshot (`e12`), by locator (`getByRole('button', {name: 'Go'})`, `getByLabel('Email')`, `getByText('Sign in')`, `getByPlaceholder('Search')`), or by CSS selector. A target that matches several elements fails and lists them with their Refs. `help targets` has the details.

## You stay in control

The extension enforces these rules, whatever the Daemon or an agent asks:

- **Pairing.** The extension talks only to the Daemon you paired it with, and refuses any message that is not correctly signed.
- **Per-site consent.** Agents read a site's pages only after you allow that site in the popup. You can instead turn on *Read any site*, until Firefox closes or always. Only you can widen consent, in the popup.
- **Blocked sites.** Sites you block are off limits, even under *Read any site*.
- **Agent tabs.** Agents open their own tabs, in a tab group named after the AI app. They may read your own tabs, with consent, but never act on them.
- **Off-limits pages.** QuickBrownFox works only on `http(s)` pages. It never touches `about:` pages, extension pages or the add-ons store.
- **Audit log.** Every call is recorded with the app and session that made it. You can view the log from the popup.
- **Local only.** Nothing leaves your computer. The Daemon and the extension talk over loopback, and QuickBrownFox collects no data.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `QUICKBROWNFOX_HOME` | `~/.quickbrownfox` | Where the Daemon keeps its state, Pairing and log |
| `QUICKBROWNFOX_PORT` | `8089` | Loopback port the extension connects to |

## How it works

```
AI app ─stdio─▶ quickbrownfox (thin forwarder) ─▶ Daemon (one per user) ─▶ QuickBrownFox extension in Firefox
```

- Each AI app starts `quickbrownfox` as an MCP server. It starts one shared Daemon in the background, so several apps can use the same Firefox at once, each in its own tab group.
- The extension connects to the Daemon over loopback only and trusts it only after you pair them.
- The MCP server has one tool, `browser`, which takes command lines such as `goto example.com` or `snapshot -i`. Run `help` for the list.

## Roadmap

- [x] **Foundations.** The shared Daemon, Pairing, the `browser` tool, tabs and history, Read consent, Blocked sites and the audit log. Several AI apps can use one Firefox at once.
- [ ] **Read the page.** Accessibility snapshots with Refs, `find`, locators, and pages with iframes and shadow DOM. *In progress.*
- [ ] **Interact.** `click`, `hover`, `fill`, `type`, `press`, `select`, `check`, `scroll` and `wait`, with Interact consent, the Stop button and redaction of typed text.
- [ ] **Power features.** `screenshot`, `eval` (off until you turn it on), dialogs, console and network requests, `upload`, `download` and `drag`.
- [ ] **Polish and release.** A redesigned popup and audit log viewer, and `npx @dulanh/quickbrownfox setup`. The [listing on addons.mozilla.org](https://addons.mozilla.org/firefox/addon/quickbrownfox-mcp/) is live.

## Development

To build QuickBrownFox from source you also need pnpm:

```bash
git clone https://github.com/DulanDev/QuickBrownFox.git
```

```bash
cd QuickBrownFox && pnpm install && pnpm build
```

To try your build in your own Firefox, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and choose `packages/extension/dist/manifest.json`. A temporary add-on stays until Firefox restarts. To run the server you built, use `node /path/to/QuickBrownFox/packages/daemon/dist/cli.js` as the command in your AI app.

To work on the code, run:

```bash
pnpm dev
```

This opens a Firefox with the extension loaded, its own profile and its own Daemon on port 8099, so it never touches your own Firefox or Daemon. Each change in `packages/extension/src` rebuilds the extension and Firefox reloads it. The profile and Daemon home live in `.dev/`, so the dev Firefox stays paired between runs. Delete `.dev/` to start over. The command prints the MCP server settings to connect an AI app to this dev Daemon. Daemon code is built once at start: restart `pnpm dev` after changing it.

To work on the popup, open the extension's debugger (**Inspect** on `about:debugging`) and turn on **Disable popup auto-hide** in its ⋯ menu, or open `moz-extension://<Internal UUID>/popup.html` in a tab.

```bash
pnpm typecheck
```

```bash
pnpm test:unit
```

```bash
pnpm test:e2e
```

```bash
pnpm lint:extension
```

This lints the built extension the way addons.mozilla.org does. It fails on any error or warning except two known ones in react-dom (its `dangerouslySetInnerHTML` support, which the popup never uses); mention those in the reviewer notes of each AMO submission.

The end-to-end tests drive a real Firefox with `web-ext`, in a temporary profile and home folder. Set `QBF_FIREFOX` to choose the Firefox binary, and `QBF_HEADFUL=1` to watch it. [AGENTS.md](AGENTS.md) describes the architecture, [GLOSSARY.md](GLOSSARY.md) the terms, and [docs/adr](docs/adr) the main decisions.

## License

[MIT](LICENSE), except `e2e/fixtures/snapshot/wikipedia.html`. That test page is a copy of a Wikipedia article, text by its contributors, under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The file names its source.

Firefox is a trademark of the Mozilla Foundation. QuickBrownFox is not made or endorsed by Mozilla.
