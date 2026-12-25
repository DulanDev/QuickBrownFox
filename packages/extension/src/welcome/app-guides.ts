/**
 * How to add the QuickBrownFox MCP server to an App. The commands and the JSON are
 * those of docs/install.md and the README: a test compares them, so change both together.
 */

/** Adds the server to every App it finds, after asking about each. */
export const SETUP_COMMAND = "npx @dulanh/quickbrownfox setup";

export interface AppGuide {
  app: string;
  /** What to do, each with the text to copy for it. The first is the way for the App's current version. */
  steps: { instruction: string; text: string }[];
  /** What else the user should know. */
  note?: string;
}

/** The JSON is a whole config: it goes as it is only into a new or empty file. */
const INTO_A_FILE_IN_USE =
  'If the file has something in it already, keep what it has. Add only the "mcpServers" part or, if the file has that part too, only the "quickbrownfox" entry inside it.';

/** The Apps whose setup docs/install.md covers, in its order. */
export const APP_GUIDES: readonly AppGuide[] = [
  {
    app: "Claude Code",
    steps: [
      {
        instruction: "Run this in a terminal:",
        text: "claude mcp add --scope user quickbrownfox -- npx -y @dulanh/quickbrownfox",
      },
    ],
  },
  {
    app: "Claude Desktop",
    steps: [
      {
        instruction: "In Claude Desktop's settings, open Developer and choose Edit Config. Put this in claude_desktop_config.json, the file it shows you:",
        text: `{
  "mcpServers": {
    "quickbrownfox": {
      "command": "npx",
      "args": ["-y", "@dulanh/quickbrownfox"]
    }
  }
}`,
      },
    ],
    note: INTO_A_FILE_IN_USE,
  },
  {
    app: "OpenCode",
    steps: [
      {
        instruction: "Run this in a terminal:",
        text: "opencode mcp add quickbrownfox --global -- npx -y @dulanh/quickbrownfox",
      },
      {
        instruction: "OpenCode 1.x has no --global. There, run this instead:",
        text: "opencode mcp add quickbrownfox -- npx -y @dulanh/quickbrownfox",
      },
    ],
  },
  {
    app: "GitHub Copilot CLI",
    steps: [
      {
        instruction: "Run this in a terminal:",
        text: "copilot mcp add quickbrownfox -- npx -y @dulanh/quickbrownfox",
      },
    ],
  },
  {
    app: "GitHub Copilot in VS Code",
    steps: [
      {
        instruction: "Put this in the file ~/.copilot/mcp-config.json, in your home folder. The GitHub Copilot CLI reads this file too.",
        text: `{
  "mcpServers": {
    "quickbrownfox": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@dulanh/quickbrownfox"],
      "tools": ["*"]
    }
  }
}`,
      },
    ],
    note: INTO_A_FILE_IN_USE,
  },
];
