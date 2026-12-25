# Install QuickBrownFox

The short version is in the [README](../README.md#install). This page has the rest: adding the MCP server by hand, and what to do when it doesn't connect.

## Add the MCP server by hand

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

## If it doesn't connect

```bash
npx @dulanh/quickbrownfox doctor
```

This checks each step in order: Node.js, QuickBrownFox's home folder, the Daemon and its port, the add-on, Pairing, data consent, and whether the two versions work together. It stops at the first one that fails and says what to do. Its exit code is 0 when all is well, and 1 when not.

It changes no settings. If no Daemon is running, it starts one for the check and stops it again. The output holds no secrets and no sites, and shows your home folder as `~`, so you can paste it into an issue.
