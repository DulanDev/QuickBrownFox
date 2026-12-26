# Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `QUICKBROWNFOX_HOME` | `~/.quickbrownfox` | Where the Daemon keeps its state, Pairing and log |
| `QUICKBROWNFOX_PORT` | the first free one of `8089`, `14089` and `24089` | Loopback port the extension connects to. If you set it, save the same port in the popup |

## Change the port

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

## Allow uploads

`upload` reads files only from the folders listed in `upload-folders.json`, in the `QUICKBROWNFOX_HOME` folder:

```json
{ "folders": ["~/Documents/uploads"] }
```

A change takes effect at the next upload, with no restart. Files and folders whose names start with a dot are always refused.
