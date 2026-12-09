/**
 * The command engine: runs a `browser` tool call, one step per command line.
 *
 * - Every line is parsed before any step runs, so a malformed line never
 *   leaves the page half-changed.
 * - Steps run in order. The first error stops the call, and the output names
 *   the failed step and says how many later steps did not run.
 * - Each finished step is reported as `✓ <command>`, followed by its output.
 *   Secret arguments (typed text) are never echoed.
 * - The whole output is capped, and the cap is reported when it applies.
 */
import { COMMANDS, type EngineContext, type Registry } from "./commands.ts";
import { parseCommandLine, type ParsedCommand } from "./parse.ts";

export type { EngineContext } from "./commands.ts";

export const BROWSER_TOOL = {
  name: "browser",
  description:
    "Read and interact with pages in the user's Firefox. Send one command per line; " +
    "the call stops at the first error. Run `help` for the commands.",
  inputSchema: {
    type: "object",
    properties: {
      commands: { type: "string", description: "Command lines, e.g. `help` or `status`." },
    },
    required: ["commands"],
  },
} as const;

/** The default cap on a call's whole output, in characters. */
export const MAX_OUTPUT_CHARS = 25_000;
/** A failed step's error is cut to this length, so the failure always shows. */
const MAX_ERROR_CHARS = 2_000;
/** A step's `✓` line is cut to this length. */
const MAX_LABEL_CHARS = 100;

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export interface EngineOptions {
  commands?: Registry;
  maxOutputChars?: number;
}

export async function callTool(
  context: EngineContext,
  name: string,
  args: Record<string, unknown> | undefined,
  options: EngineOptions = {},
): Promise<ToolResult> {
  if (name !== BROWSER_TOOL.name) return result(`unknown tool ${name}`, true);
  const text = typeof args?.commands === "string" ? args.commands : "";
  const { commands = COMMANDS, maxOutputChars = MAX_OUTPUT_CHARS } = options;
  const { output, failure } = await runSteps(context, commands, text);
  return result(cap(output, failure, maxOutputChars), failure !== undefined);
}

interface Step {
  line: string;
  command: ParsedCommand;
}

async function runSteps(
  engine: EngineContext,
  commands: Registry,
  text: string,
): Promise<{ output: string[]; failure?: string }> {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  if (lines.length === 0) {
    return { output: [], failure: "no command given. Pass `commands`, e.g. `help`." };
  }

  const steps: Step[] = [];
  for (const [index, line] of lines.entries()) {
    try {
      steps.push({ line, command: parseCommandLine(line, (n) => commands.get(n)) });
    } catch (error) {
      // Only the first word is shown: an unparsed line can't tell secret arguments apart.
      const name = truncate(line.split(/\s/, 1)[0]!, MAX_LABEL_CHARS);
      const failed = failedStep(index, lines.length, name, message(error));
      return { output: [], failure: `${failed}\nNo steps ran.` };
    }
  }

  const output: string[] = [];
  for (const [index, step] of steps.entries()) {
    const label = stepLabel(step.command, commands);
    let stepOutput: string | void;
    try {
      stepOutput = await commands.get(step.command.name)!.run({ engine, commands }, step.command);
    } catch (error) {
      const notRun = steps.length - index - 1;
      const tail = notRun > 0 ? `\n${notRun} later step${notRun === 1 ? "" : "s"} did not run.` : "";
      return { output, failure: failedStep(index, steps.length, label, message(error)) + tail };
    }
    output.push(`✓ ${label}`);
    if (stepOutput) output.push(stepOutput);
  }
  return { output };
}

function failedStep(index: number, total: number, label: string, error: string): string {
  const head = total === 1 ? `✗ ${label}` : `✗ step ${index + 1} of ${total} failed: ${label}`;
  return `${head}\n${truncate(error, MAX_ERROR_CHARS)}`;
}

/** The command as written, with secret arguments hidden, cut to one short line. */
function stepLabel(command: ParsedCommand, commands: Registry): string {
  const specs = commands.get(command.name)?.args ?? [];
  const words = [command.name];
  command.args.forEach((arg, index) => {
    const spec = specs[Math.min(index, specs.length - 1)];
    words.push(spec?.secret ? '"***"' : quote(arg));
  });
  for (const [flag, value] of Object.entries(command.flags)) {
    words.push(value === true ? `--${flag}` : `--${flag} ${quote(value)}`);
  }
  return truncate(words.join(" "), MAX_LABEL_CHARS);
}

function quote(word: string): string {
  if (word !== "" && !/[\s"'\\]/.test(word)) return word;
  return `"${word.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/** Joins the output, cutting the steps' part so that the failure and the note always fit. */
function cap(output: string[], failure: string | undefined, max: number): string {
  const tail = failure === undefined ? [] : [failure];
  const full = [...output, ...tail].join("\n");
  if (full.length <= max) return full;

  const shown = output.join("\n");
  const note = (hidden: number) =>
    `[output cut at ${max.toLocaleString("en-US")} characters: ${hidden.toLocaleString("en-US")} more not shown]`;
  const reserved = note(shown.length).length + (failure ? failure.length + 1 : 0) + 1;
  const kept = cut(shown, Math.max(0, max - reserved));
  return [kept, note(shown.length - kept.length), ...tail].filter((p) => p !== "").join("\n");
}

/** The start of `text`, at most `max` characters, ending at a line break if one is near. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const lineEnd = text.lastIndexOf("\n", max);
  if (lineEnd > max / 2) end = lineEnd;
  // Don't split a surrogate pair.
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  return text.slice(0, end);
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${cut(text, max - 1)}…`;
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

const result = (text: string, isError: boolean): ToolResult => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError } : {}),
});
