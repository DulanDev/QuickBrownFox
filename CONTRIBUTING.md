# Contributing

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

## The README pictures

The cards in the README are small HTML pages in `docs/assets/src/`, in the style of `cards.css`. To change one, edit its page and render it again:

```bash
pnpm readme-images
```

This opens each page in headless Firefox and saves `docs/assets/<name>.png` and `docs/assets/<name>-dark.png`. Name cards to render only those, such as `pnpm readme-images hero`. The numbers on the `sizes` card were measured on the Wikipedia fixture with `get markdown`, `snapshot -i` and `get text`: measure again if the snapshot changes.
