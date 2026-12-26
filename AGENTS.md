# AGENTS.md

QuickBrownFox is an MCP server and Firefox extension that let AI apps read **and interact with** pages in the user's real Firefox: click, type, fill, snapshot, screenshot, and so on.

## Architecture

```
AI app ─stdio─▶ thin MCP process ─ws─▶ daemon (one per user)
                                         └─ command engine: parser, targets, output, help
                                              ▼ generic RPC {id, method, params} ⇄ {id, result|error}, signed, loopback only
                                   Firefox extension (MV2 background page)
                                     ├─ policy: consent, deny list, Stop, audit log, agent tabs
                                     ├─ WebExtension APIs: tabs, history, captureTab, webRequest, downloads
                                     └─ content engine (all frames): snapshot, refs, locators, actions
```

- **One `browser` MCP tool** takes command lines (`goto`, `click e12`, `fill e5 "x" --submit`), runs many steps per call and stops at the first error. Keep the tool's description short. Detail goes in `help <command>`.
- **The daemon is shared.** Each AI app runs a thin forwarder. The daemon keeps one session per client, each with its own current tab, refs and agent tab group, so several AI apps can use one Firefox at once.
- **The intelligence lives in the daemon.** The extension exposes small primitives. A new command normally means daemon code plus at most one new RPC method.
- **Firefox has no `debugger` API**, so the engine runs in content scripts with synthetic DOM events. Prefer the Firefox-only APIs where they help:
  - `tabs.captureTab` screenshots background tabs.
  - `webRequest.filterResponseData` gives response bodies.
  - `element.openOrClosedShadowRoot` reaches closed shadow roots.
- **The extension stays on Manifest V2.** Its persistent background page keeps the WebSocket alive.

## Safety rules the extension enforces

The extension applies these whatever the daemon asks:

- It talks only to the Daemon it was paired with, on `127.0.0.1`. It looks for that Daemon on a fixed list of ports, and greets whatever listens there, but uses only the Daemon that proves the Pairing (see `docs/adr/0012-a-short-list-of-ports.md`). Only the user sets another port, in the popup. Pairing finishes only through the code the user types into its popup, and after Pairing it refuses any message that is not correctly signed. In the Daemon, such a code also replaces the Pairing of another profile, if that one is not connected (see `docs/adr/0009-a-code-may-replace-a-pairing.md`).
- It acts only on `http(s)` pages, plus `about:blank` for new agent tabs. It never acts on `about:` pages, `moz-extension:` pages or the add-ons store.
- Every agent call needs the user's data consent, which Firefox asks for when they pair: the manifest lists `browsingActivity` and `websiteContent` as optional data (see `docs/adr/0007-data-consent-when-pairing.md`).
- Reading and interacting with a site need the user's per-site consent, at two levels: Read and Interact. The user may instead turn on Read any site in the popup, which never covers Blocked sites (see `docs/adr/0005-read-any-site.md`). Only the user widens consent, in the popup: nothing an agent or the Daemon sends can.
- While the user has Interaction turned off in the popup, nothing that needs Interact consent runs, on any Site, whatever they granted: such a step fails at once and asks for nothing. Reading, `goto`, `back`, `forward` and `reload` still work. Only the popup turns it on again (see `docs/adr/0015-the-user-can-rule-out-interaction.md`).
- The same holds on a Read-only site, for that Site alone: nothing there can be acted on, its frames included, until the user lifts it in the popup. A read-only frame rules out only itself. Being read-only gives no Read consent, and blocking and then unblocking a Site leaves it read-only (see `docs/adr/0015-the-user-can-rule-out-interaction.md`).
- Agents interact only in agent tabs. They may read the user's own tabs, but never act on them (see `docs/adr/0002-agents-interact-only-in-agent-tabs.md`).
- A step that waited for the user's consent asks the policy again before it runs, on the page the tab shows by then. It waits 45 s at most, and not at all once the user turns waiting off in the popup (see `docs/adr/0011-a-step-waits-for-consent.md`).
- The Stop button halts every session.
- Every call is written to the audit log with the session that made it. Calls in private windows are logged in memory only, until Firefox or the extension restarts: never write them to storage. If it is not known whether a call was in a private window, do not save it.
- Output never echoes typed text, and it is capped.
- `eval` stays off until the user turns it on.

## Tests

- Drive a real Firefox with `web-ext run` and a temporary profile.
- Use random ports and a temporary home directory, so tests never touch the user's own daemon or profile.
- Every temporary folder a test uses, including the Firefox profile, comes from `harness.tempDir()`, so `harness.close()` removes it. Never let web-ext or Firefox create a temporary folder the harness does not know about.
- Serve your own fixture pages: forms, iframes, shadow DOM, dialogs, drag, new tabs.
- For tests that need several Sites, use the host names in `TEST_HOSTS` (`e2e/harness.ts`), such as `qbf.test` and `www.qbf.test`. The harness points them at the fixture server through Firefox's `network.dns.localDomains` pref.
- `pnpm typecheck` checks every package and `e2e/`. `pnpm test:unit` runs the unit tests and `pnpm test:e2e` the end-to-end tests. `pnpm test` runs both.
- The end-to-end harness is `e2e/harness.ts`. It builds first, then starts the thin forwarder as an App would. Set `QBF_FIREFOX` to choose the Firefox binary, and `QBF_HEADFUL=1` to watch Firefox.
- `e2e/setup.test.ts` runs the built `setup` command with a temporary home and fake App commands alone on `PATH`, so it never reaches the real Apps or their configs. It needs `python3`, whose `pty` module gives the command a terminal to ask in.
- Where the user acts in the popup (typing the Pairing code, un-pairing), the harness acts as the user through **Marionette**, Firefox's built-in remote protocol, with our own small client in `e2e/marionette.ts`. `e2e/popup.ts` clicks the toolbar button, reads the popup's text, and clicks and types with trusted mouse and key events. Find fields by their label and buttons by their name, as a user would.
  - Firefox's remote protocols can't see extension pages (bug 1755014), so the harness works from the browser's chrome window. For that it launches Firefox with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` and the pref `extensions.webextensions.remote` set to false. These settings exist only in tests.
  - `pairThroughPopup` also presses Don't wait in the popup, so that a step without consent fails at once. Pass `{ stepsWait: true }` for tests of the wait itself, and answer its request: each wait without an answer takes 45 s.
  - Never add a test-only channel (a message, page or pref) to the shipped extension.

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default role names (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), recorded as a `Status:` line in each issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
