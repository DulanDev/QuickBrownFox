<p align="center">
  <img src="docs/assets/readme-banner.png" alt="QuickBrownFox – AI browser control for Firefox" width="75%">
</p>

# QuickBrownFox – AI browser control for Firefox

QuickBrownFox is an [MCP](https://modelcontextprotocol.io) server and a browser extension that let AI apps, such as Claude Code or Claude Desktop, read and interact with pages in **your own Firefox**, with your sign-ins and tabs, under your control.

> **Early preview.** Agents can read pages, click, type, fill in forms, take screenshots, and upload and download files, each within the consent you give.

## Install

You need Node.js 20 or later and Firefox 142 or later.

### 1. Add the MCP server to your AI apps

```bash
npx @dulanh/quickbrownfox setup
```

This finds Claude Code, Claude Desktop, OpenCode, GitHub Copilot CLI and GitHub Copilot in VS Code on your computer. It shows the change for each one, and makes it only after you say yes. Restart the apps you added it to.

The MCP server is the [`@dulanh/quickbrownfox`](https://www.npmjs.com/package/@dulanh/quickbrownfox) package on npm. Your AI app runs it with `npx`, so there is nothing else to install. To add it yourself, see [Add the MCP server by hand](#add-the-mcp-server-by-hand).

### 2. Install the extension

Install [QuickBrownFox from addons.mozilla.org](https://addons.mozilla.org/firefox/addon/quickbrownfox-mcp/). Firefox keeps it up to date.

After the first install it opens a page with these same steps, which shows when your AI app connects and when Pairing is done. While nothing is connected, **How to set up** in the popup opens it again.

### 3. Pair

The first time an agent uses the browser, the call fails with a short Pairing code. Click the QuickBrownFox button in the Firefox toolbar and type the code into the popup. Firefox then asks if QuickBrownFox may collect browsing activity and website content: allow it, so that the extension can share them with your AI app. Pairing is done once per computer and Firefox profile. After you reinstall the add-on, or to move to another Firefox profile, pair again the same way: the new code replaces the old Pairing.

### If it doesn't connect

```bash
npx @dulanh/quickbrownfox doctor
```

This checks each step in order: Node.js, QuickBrownFox's home folder, the Daemon and its port, the add-on, Pairing, data consent, and whether the two versions work together. It stops at the first one that fails and says what to do. Its exit code is 0 when all is well, and 1 when not.

It changes no settings. If no Daemon is running, it starts one for the check and stops it again. The output holds no secrets and no sites, and shows your home folder as `~`, so you can paste it into an issue.

### Add the MCP server by hand

For Claude Code:

```bash
claude mcp add --scope user quickbrownfox -- npx -y @dulanh/quickbrownfox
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
opencode mcp add quickbrownfox --global -- npx -y @dulanh/quickbrownfox
```

OpenCode 1.x has no `--global`: leave it out there. Or add it to `~/.config/opencode/opencode.json` yourself:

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

## Commands

### Tabs and navigation

| Command | What it does |
| --- | --- |
| `goto <url>` | Open a URL in the session's agent tab and wait for it to load |
| `back`, `forward`, `reload` | Move in the current tab's history, or load the page again |
| `tab list`, `tab select <id>`, `tab close [<id>]` | List the tabs, choose the one later commands use, or close an agent tab |

### Read

| Command | What it does |
| --- | --- |
| `snapshot [<target>] [-i] [--depth <n>]` | Outline the page's accessible elements, or one element's part of the page, with a Ref (such as `e12`) on each element you can act on |
| `find "<text>"` | List the visible elements whose name or text contains the text, with their Refs |
| `get url\|title\|text` | Read the current tab's URL, title or visible text. A long text comes in parts: the note under each part gives the command for the next, such as `get text --offset 20000` |
| `get markdown [<target>]` | Read the page's main part, or one element, as Markdown: headings, lists, links, tables, quotes and code. A page that marks no main part is read whole, and the first line says so. `--offset <n>` reads on |
| `get links [<target>]` | List the links the page or one element shows, with their text and URLs. `--offset <n>` skips the first links |
| `get text\|value <target>`, `get count <target>` | Read one element's text or a field's value, or count the elements a target matches |
| `wait <ms>`, `wait <target>`, `wait --text "<text>"` | Wait a time, or until an element or some text shows |
| `screenshot [<target>] [--full]` | Take an image of the visible part of the tab, one element or the whole page |
| `console [--errors] [--clear]` | Show an agent tab's console messages and uncaught errors |
| `requests [<id>] [--body]` | List the requests the tab made, or show one with its headers and response body. `--failed`, `--type`, `--method` and `--url` filter the list |

### Interact

These work only in the session's own agent tabs, under your Interact consent for the site.

| Command | What it does |
| --- | --- |
| `click <target>`, `dblclick <target>`, `hover <target>` | Click, double-click or move the pointer onto an element |
| `fill <target> "<text>" [--submit]` | Replace a field's text, and optionally submit its form |
| `type <target> "<text>"` | Type into a field key by key, for autocompletes and keyboard widgets |
| `press [<target>] <key>` | Press a key, with or without modifiers |
| `select <target> <option>...` | Choose options in a `<select>`, by value or label |
| `check <target>`, `uncheck <target>` | Set a checkbox or switch, or check a radio button |
| `scroll down\|up [<pixels>]`, `scroll <target>` | Scroll the page, or bring an element into view |
| `drag <source> <target>` | Drag one element onto another |
| `dialog accept ["<text>"]`, `dialog dismiss` | Set the answer for the next alert, confirm or prompt |
| `upload <target> <path>...` | Attach files to a file input, from [folders you allow](#allow-uploads) |
| `download <url\|target>` | Download a file from its URL or by clicking its link, and report where Firefox saved it |
| `eval "<script>"` | Run a script in the page and show its result. Off until you turn it on in the popup |

### Help

| Command | What it does |
| --- | --- |
| `status` | Check that the extension is connected, and show its version and the Daemon's |
| `help [<command>]` | List the commands, or show how to use one |

One call can hold several commands, one per line. They run in order, and the call stops at the first error.

A `<target>` names an element by its Ref from a snapshot (`e12`), by locator (`getByRole('button', {name: 'Go'})`, `getByLabel('Email')`, `getByText('Sign in')`, `getByPlaceholder('Search')`), or by CSS selector. A target that matches several elements fails and lists them with their Refs. `help targets` has the details.

Actions use synthetic events, because Firefox gives extensions no way to send trusted ones. A page that insists on trusted input may ignore them.

## You stay in control

The extension enforces these rules, whatever the Daemon or an agent asks:

- **Pairing.** The extension talks only to the Daemon you paired it with, and refuses any message that is not correctly signed.
- **Data consent.** Nothing about your tabs or pages is shared until you accept Firefox's prompt when you pair. You can take that back in `about:addons`.
- **Per-site consent.** Agents read a site's pages only after you allow that site in the popup. You can instead turn on *Read any site*, until Firefox closes or always. Only you can widen consent, in the popup.
- **Interact consent.** Acting on a site needs its own permission, for one session or always. *Read any site* never gives it.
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

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `QUICKBROWNFOX_HOME` | `~/.quickbrownfox` | Where the Daemon keeps its state, Pairing and log |
| `QUICKBROWNFOX_PORT` | the first free one of `8089`, `14089` and `24089` | Loopback port the extension connects to. If you set it, save the same port in the popup |

### Change the port

You normally don't need to. The Daemon takes the first free port of 8089, 14089 and 24089, and the extension looks on all three. So another program on one of them, such as Browser Control MCP on 8089, is not in the way. `status` and the popup show the port in use.

To find the Daemon, the extension has to try those ports, about every 5 seconds while it isn't connected. Browser Control MCP takes any visitor for its own add-on, so each try on 8089 cuts it off from the real one until its server restarts. To use both add-ons in one Firefox, choose a port for QuickBrownFox yourself, as below. The extension then leaves 8089 alone.

Also choose one if all three are taken, or if the popup says that more than one program answers as the Daemon. Both sides then use only that port, so the two settings must match:

1. Set `QUICKBROWNFOX_PORT` to a free port from 1024 to 65535 in the MCP config of every AI app that uses QuickBrownFox, then restart those apps.
2. Click the QuickBrownFox button in the Firefox toolbar, type the same number under **Daemon port** and click **Save port**. The popup refuses the few ports that Firefox itself blocks, such as 6000. The extension connects there at once and remembers the port. **Use default ports** goes back to all three.

If more than one program answers, the second step is enough: type the port your AI app names. Once you have paired, you can go back to the default ports, as the extension then recognizes its own Daemon.

All your AI apps share one Daemon, and a running Daemon keeps its port. If one is still running on the old port, stop it first: its process id is the `pid` in `daemon.json`, in the `QUICKBROWNFOX_HOME` folder.

For example, with Claude Code:

```bash
claude mcp add quickbrownfox --env QUICKBROWNFOX_PORT=8123 -- npx -y @dulanh/quickbrownfox
```

### Allow uploads

`upload` reads files only from the folders listed in `upload-folders.json`, in the `QUICKBROWNFOX_HOME` folder:

```json
{ "folders": ["~/Documents/uploads"] }
```

A change takes effect at the next upload, with no restart. Files and folders whose names start with a dot are always refused.

## How it works

```
AI app ─stdio─▶ quickbrownfox (thin forwarder) ─▶ Daemon (one per user) ─▶ QuickBrownFox extension in Firefox
```

- Each AI app starts `quickbrownfox` as an MCP server. It starts one shared Daemon in the background, so several apps can use the same Firefox at once, each in its own tab group.
- The extension connects to the Daemon over loopback only and trusts it only after you pair them.
- The MCP server has one tool, `browser`, which takes command lines such as `goto example.com` or `snapshot -i`. Run `help` for the list.

## Roadmap

- [x] **Foundations.** The shared Daemon, Pairing, the `browser` tool, tabs and history, Read consent, Blocked sites and the audit log. Several AI apps can use one Firefox at once.
- [x] **Read the page.** Accessibility snapshots with Refs, `find`, locators, and pages with iframes and shadow DOM.
- [x] **Interact.** `click`, `hover`, `fill`, `type`, `press`, `select`, `check`, `scroll` and `wait`, with Interact consent, the Stop button and redaction of typed text.
- [x] **Power features.** `screenshot`, `eval` (off until you turn it on), dialogs, console and network requests, `upload`, `download` and `drag`.
- [ ] **Polish and release.** A redesigned popup and audit log viewer. `npx @dulanh/quickbrownfox setup` adds QuickBrownFox to your AI apps, and the [listing on addons.mozilla.org](https://addons.mozilla.org/firefox/addon/quickbrownfox-mcp/) is live.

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

To work on the popup, open the extension's debugger (**Inspect** on `about:debugging`) and turn on **Disable popup auto-hide** in its ⋯ menu, or open `moz-extension://<Internal UUID>/popup.html` in a tab. The welcome page is `welcome.html` at the same address. It doesn't open by itself for a temporary add-on.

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
