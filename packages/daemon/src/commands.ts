/**
 * The command registry. Each command is described and implemented in one
 * place: its shape (for the parser), its help text, and what it does.
 * To add a command, write a `CommandSpec` and add it to `COMMANDS`.
 */
import {
  ExtensionMethods,
  RpcError,
  type PingResult,
  type RpcPeer,
} from "@quickbrownfox/protocol";
import type { CommandShape, ParsedCommand } from "./parse.ts";

export interface EngineContext {
  /** The connected extension, if any. */
  extension(): RpcPeer | undefined;
  extensionPort: number;
}

export interface RunContext {
  engine: EngineContext;
  commands: Registry;
}

export interface CommandSpec extends CommandShape {
  /** One line for the `help` list. */
  summary: string;
  /** More detail for `help <command>`, if the usage line and flags aren't enough. */
  details?: string;
  /** Does the step. Returns its output, if any. Throws to fail the step. */
  run(context: RunContext, command: ParsedCommand): Promise<string | void>;
}

export type Registry = ReadonlyMap<string, CommandSpec>;

export function createRegistry(commands: readonly CommandSpec[]): Registry {
  const registry = new Map<string, CommandSpec>();
  for (const command of [...commands, help]) {
    if (registry.has(command.name)) throw new Error(`command ${command.name} registered twice`);
    registry.set(command.name, command);
  }
  return registry;
}

/** The usage line, such as `fill <target> <text> [--submit]`. */
export function usage(command: CommandShape): string {
  const args = (command.args ?? []).map((a) => {
    const name = `<${a.name}>${a.rest ? "..." : ""}`;
    return a.required ? name : `[${name}]`;
  });
  const flags = (command.flags ?? []).map((f) => `[--${f.name}${f.value ? ` ${f.value}` : ""}]`);
  return [command.name, ...args, ...flags].join(" ");
}

const OVERVIEW = [
  "Send one command per line. Steps run in order, and the call stops at the first error.",
  'Quote arguments that contain spaces: "a b". Flags look like --name or -x.',
  "Run `help <command>` for a command's usage.",
];

const help: CommandSpec = {
  name: "help",
  summary: "List the commands, or show how to use one.",
  args: [{ name: "command" }],
  async run({ commands }, { args: [name] }) {
    if (name === undefined) {
      const width = Math.max(...[...commands.keys()].map((n) => n.length));
      const list = [...commands.values()].map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`);
      return [...OVERVIEW, "", "Commands:", ...list].join("\n");
    }
    const command = commands.get(name);
    if (!command) throw new Error(`unknown command "${name}". Run \`help\` for the list of commands.`);
    const lines = [`Usage: ${usage(command)}`, "", command.summary];
    if (command.details) lines.push("", command.details);
    if (command.flags?.length) {
      lines.push("", "Flags:");
      for (const flag of command.flags) {
        const short = flag.short ? `-${flag.short}, ` : "";
        lines.push(`  ${short}--${flag.name}${flag.value ? ` ${flag.value}` : ""}  ${flag.summary}`);
      }
    }
    return lines.join("\n");
  },
};

const status: CommandSpec = {
  name: "status",
  summary: "Check that the QuickBrownFox add-on is connected.",
  async run({ engine }) {
    const extension = engine.extension();
    if (!extension) throw notConnected(engine);
    try {
      const info = await extension.call<PingResult>(ExtensionMethods.ping);
      return `extension connected (QuickBrownFox ${info.extensionVersion}, browser ${info.browserVersion})`;
    } catch (error) {
      if (error instanceof RpcError && error.code === "NOT_CONNECTED") throw notConnected(engine);
      throw error;
    }
  },
};

function notConnected(engine: EngineContext): Error {
  return new Error(
    "extension not connected. Ask the user to open Firefox with the QuickBrownFox add-on " +
      `installed and enabled. It connects to the Daemon on port ${engine.extensionPort}.`,
  );
}

/** Every command the `browser` tool knows. `help` is added by `createRegistry`. */
export const COMMANDS: Registry = createRegistry([status]);
