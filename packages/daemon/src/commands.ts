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
import { unknownCommand, type CommandShape, type FlagSpec, type ParsedCommand } from "./parse.ts";

export interface EngineContext {
  /**
   * The connected, paired extension, or undefined when none is connected.
   * Throws, with what to tell the user, when it is connected but not paired.
   */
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
  const flags = (command.flags ?? []).map((f) => `[${flagUsage(f)}]`);
  return [command.name, ...args, ...flags].join(" ");
}

/** A flag as written in usage, such as `--depth <n>`. */
function flagUsage(flag: FlagSpec): string {
  return `--${flag.name}${flag.value ? ` ${flag.value}` : ""}`;
}

/**
 * A parsed step as one command line, for its `✓` line.
 * Secret arguments and flag values show as `"***"`.
 */
export function describeStep(command: ParsedCommand, spec: CommandShape): string {
  const argSpecs = spec.args ?? [];
  const words = [command.name];
  command.args.forEach((arg, index) => {
    // Words past the last argument belong to it: it is a rest argument.
    const argSpec = argSpecs[Math.min(index, argSpecs.length - 1)];
    words.push(argSpec?.secret ? SECRET : quote(arg));
  });
  for (const [name, value] of Object.entries(command.flags)) {
    const flagSpec = spec.flags?.find((f) => f.name === name);
    if (value === true) words.push(`--${name}`);
    else words.push(`--${name} ${flagSpec?.secret ? SECRET : quote(value)}`);
  }
  return words.join(" ");
}

const SECRET = '"***"';

function quote(word: string): string {
  if (word !== "" && !/[\s"'\\]/.test(word)) return word;
  return `"${word.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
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
  check({ args: [name] }, lookup) {
    if (name !== undefined && !lookup(name)) throw unknownCommand(name);
  },
  async run({ commands }, { args: [name] }) {
    if (name === undefined) {
      const width = Math.max(...[...commands.keys()].map((n) => n.length));
      const list = [...commands.values()].map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`);
      return [...OVERVIEW, "", "Commands:", ...list].join("\n");
    }
    const command = commands.get(name);
    if (!command) throw unknownCommand(name);
    const lines = [`Usage: ${usage(command)}`, "", command.summary];
    if (command.details) lines.push("", command.details);
    if (command.flags?.length) {
      lines.push("", "Flags:");
      for (const flag of command.flags) {
        const short = flag.short ? `-${flag.short}, ` : "";
        lines.push(`  ${short}${flagUsage(flag)}  ${flag.summary}`);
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
