/**
 * The Apps `setup` knows: how to tell that one is installed, where it keeps its MCP
 * servers for all projects, and how to add one. Checked against each App's own docs.
 */
import { accessSync, constants, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { JsonObject } from "./config-json.ts";

const PACKAGE = "@dulanh/quickbrownfox";
export const ENTRY_NAME = "quickbrownfox";
const RUN = ["npx", "-y", PACKAGE];

export interface SetupApp {
  name: string;
  installed: boolean;
  /** The config files it reads for every project. The first that exists is the one to change. */
  files: string[];
  /** The keys its servers may sit under. The first is where a new one goes. */
  serversAt: string[][];
  /** The entry that runs QuickBrownFox, in the App's own format. */
  entry: JsonObject;
  /** The App's own command that adds the entry, if it has one. */
  command?: AppCommand;
  /** Why `setup` can't tell which file this App reads here. It then only prints the config. */
  printOnly?: string;
  /** Anything else the user should know about the change. */
  note?: string;
}

export interface AppCommand {
  /** Where the command is, or undefined if it isn't installed. */
  path: string | undefined;
  /** As the user would type it. */
  words: string[];
  /** The same for an older version, to try if that adds nothing. */
  older?: string[];
}

export function findApps(): SetupApp[] {
  const home = homedir();
  const { env } = process;
  // Where programs keep their settings: OpenCode uses the XDG folder on every system.
  const xdgConfig = env.XDG_CONFIG_HOME || join(home, ".config");
  const appData = env.APPDATA || join(home, "AppData", "Roaming");
  const settings =
    process.platform === "darwin"
      ? join(home, "Library", "Application Support")
      : process.platform === "win32"
        ? appData
        : xdgConfig;

  const claude = findCommand("claude");
  const opencode = findCommand("opencode");
  const copilot = findCommand("copilot");
  const storeClaude = isStoreClaude();
  const copilotConfig = join(env.COPILOT_HOME || join(home, ".copilot"), "mcp-config.json");
  const [command, ...args] = RUN;
  const copilotEntry = { type: "stdio", command, args, tools: ["*"] };

  return [
    {
      name: "Claude Code",
      installed: claude !== undefined,
      files: [join(env.CLAUDE_CONFIG_DIR || home, ".claude.json")],
      serversAt: [["mcpServers"]],
      entry: { type: "stdio", command, args },
      command: { path: claude, words: ["claude", "mcp", "add", "--scope", "user", ENTRY_NAME, "--", ...RUN] },
    },
    {
      name: "Claude Desktop",
      installed: existsSync(join(settings, "Claude")) || storeClaude,
      files: [join(settings, "Claude", "claude_desktop_config.json")],
      serversAt: [["mcpServers"]],
      entry: { command, args },
      printOnly: storeClaude
        ? "This Claude Desktop came as a Windows app package, which may keep its config in another folder. " +
          "Open the file from Claude's Settings > Developer > Edit Config."
        : undefined,
    },
    {
      name: "OpenCode",
      installed: opencode !== undefined,
      files: ["opencode.json", "opencode.jsonc"].map((file) => join(xdgConfig, "opencode", file)),
      // OpenCode 1.x put the servers right under "mcp".
      serversAt: [["mcp", "servers"], ["mcp"]],
      entry: { type: "local", command: RUN },
      command: {
        path: opencode,
        words: ["opencode", "mcp", "add", ENTRY_NAME, "--global", "--", ...RUN],
        // OpenCode 1.x has no --global, and always adds to the global config.
        older: ["opencode", "mcp", "add", ENTRY_NAME, "--", ...RUN],
      },
    },
    {
      name: "GitHub Copilot CLI",
      installed: copilot !== undefined,
      files: [copilotConfig],
      serversAt: [["mcpServers"]],
      entry: copilotEntry,
      command: { path: copilot, words: ["copilot", "mcp", "add", ENTRY_NAME, "--", ...RUN] },
    },
    {
      name: "GitHub Copilot in VS Code",
      installed: existsSync(join(settings, "Code")),
      files: [copilotConfig],
      serversAt: [["mcpServers"]],
      entry: copilotEntry,
      note: "The GitHub Copilot CLI reads this file too.",
    },
  ];
}

/**
 * Whether an MCP server entry runs QuickBrownFox as an App should, whatever the entry's
 * name, version or environment. A word after the package would be a command, such as `daemon`.
 */
export function runsQuickBrownFox(entry: unknown): boolean {
  const { command, args } = (entry ?? {}) as JsonObject;
  const last = [command, args ?? []].flat().at(-1);
  return last === PACKAGE || String(last).startsWith(`${PACKAGE}@`);
}

/** Whether the user turned the entry off: OpenCode 1.x writes that as `enabled`, 2 as `disabled`. */
export function isTurnedOff(entry: unknown): boolean {
  const { enabled, disabled } = entry as JsonObject;
  return enabled === false || disabled === true;
}

/** Claude Desktop from a Windows app package: Windows may redirect its settings folder. */
function isStoreClaude(): boolean {
  const { LOCALAPPDATA } = process.env;
  if (process.platform !== "win32" || !LOCALAPPDATA) return false;
  try {
    return readdirSync(join(LOCALAPPDATA, "Packages")).some((name) => name.startsWith("Claude_"));
  } catch {
    return false;
  }
}

/** The full path of a command on PATH. */
function findCommand(name: string): string | undefined {
  const windows = process.platform === "win32";
  const extensions = windows ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter(isAbsolute)
    .flatMap((dir) => extensions.map((extension) => join(dir, name + extension)))
    .find((path) => {
      try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile();
      } catch {
        return false;
      }
    });
}
