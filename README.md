<p align="center">
  <img src="docs/assets/readme-banner.png" alt="QuickBrownFox – AI browser control for Firefox" width="100%">
</p>

# QuickBrownFox

QuickBrownFox is an MCP server and a browser extension that let AI apps read pages in your real Firefox, and act on them, under your control.

> **Status: early development.** Navigation, tabs, page text and snapshots work today. Interaction (`click`, `type`, `fill` and more) is next on the roadmap.

## How it works

```
AI app ─stdio─▶ quickbrownfox (thin forwarder) ─ws─▶ daemon (one per user) ─ws─▶ Firefox extension
```

- Each AI app runs `quickbrownfox`, a thin forwarder. It starts a shared daemon if none is running.
- The daemon keeps one session per app, each with its own tabs, so several AI apps can use one Firefox at once.
- The extension does the work in the browser and enforces the safety rules, whatever the daemon asks.

The app sees one MCP tool, `browser`. It takes command lines and runs several steps per call:

```
goto https://example.com
snapshot -i
get text
```

## Commands

| Command | What it does |
| --- | --- |
| `help [command]` | List the commands, or show how to use one. |
| `status` | Check that the extension is connected. |
| `goto <url>` | Open a URL in the session's agent tab and wait for it to load. |
| `back`, `forward`, `reload` | Move through the current tab's history and wait for the page to load. |
| `get url\|title\|text` | Read the current tab's URL, title or visible text. |
| `snapshot [-i] [--depth <n>]` | Show the page as an outline, with a ref (such as `e12`) on each element you can act on. |
| `tab list\|select\|close` | List the tabs, pick the one later commands act on, or close an agent tab. |

## You stay in control

- **Pairing.** The extension talks only to the daemon you paired it with. The first time an app uses the browser, it shows a 6-digit code. You type it into the extension's popup.
- **Per-site consent.** Reading and interacting with a site each need your consent, given in the popup. Nothing an agent sends can widen it.
- **Agent tabs.** Agents may read your own tabs, but they act only in tabs they opened themselves, shown in their own tab group.
- **Safe pages only.** The extension never acts on `about:` pages, extension pages or the add-ons store.
- **Audit log.** Every call is logged with the session that made it, and you can read the log in the popup.

## Run it from source

You need Node.js 20 or later, pnpm and Firefox 140 or later.

```bash
pnpm install
```

```bash
pnpm build
```

1. In Firefox, open `about:debugging`, choose **This Firefox**, then **Load Temporary Add-on…**, and pick `packages/extension/dist/manifest.json`.
2. Add QuickBrownFox to your AI app's MCP settings, using the absolute path to your clone:

   ```json
   {
     "mcpServers": {
       "quickbrownfox": {
         "command": "node",
         "args": ["/path/to/QuickBrownFox/packages/daemon/dist/cli.js"]
       }
     }
   }
   ```

3. Ask the app to use the browser. When it shows a pairing code, click the QuickBrownFox toolbar button and type the code.

The daemon keeps its files in `~/.quickbrownfox` and listens on port 8089. Set `QUICKBROWNFOX_HOME` or `QUICKBROWNFOX_PORT` to change them. If you change the port, set it when you run `pnpm build` too, so the extension connects to the same one.

## Development

```bash
pnpm typecheck
```

```bash
pnpm test
```

`pnpm test:unit` and `pnpm test:e2e` run each half on its own. The end-to-end tests drive a real Firefox with a temporary profile. Set `QBF_FIREFOX` to choose the Firefox binary, and `QBF_HEADFUL=1` to watch it.

Design decisions are recorded in [`docs/adr/`](docs/adr/), and the project's terms in [`GLOSSARY.md`](GLOSSARY.md). [`AGENTS.md`](AGENTS.md) describes the architecture in more detail.
