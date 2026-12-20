/**
 * The command engine: runs a `browser` tool call, one step per command line.
 *
 * - Every line is parsed before any step runs, so a malformed line never
 *   leaves the page half-changed.
 * - Steps run in order. The first error stops the call, and the output names
 *   the failed step and says how many later steps did not run.
 * - Each finished step is reported as `✓ <command>`, followed by its output.
 *   Secret arguments (typed text) are never echoed, not even in an error.
 * - The whole output is capped, and the cap is reported when it applies, with
 *   how to read on if it cuts a step that can.
 * - A step may also give an image, such as a screenshot. Images follow the
 *   text in the reply, at most MAX_CALL_IMAGES of them; each is capped by its maker.
 * - The Daemon owns every time limit: each step has its own, and the call as a
 *   whole has `MAX_CALL_MS`, checked between steps. The thin forwarder waits
 *   longer than both, and gives up only on a Daemon that hangs.
 * - When the App disconnects, the call stops before its next step.
 */
import { MAX_CALL_MS, redact } from "@quickbrownfox/protocol";
import { COMMANDS, describeStep, MAX_CALL_IMAGES, secretsOf, type EngineContext, type Registry, type StepImage, type StepOutput } from "./commands.ts";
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

export { MAX_CALL_IMAGES } from "./commands.ts";

export type TextContent = { type: "text"; text: string };
/** An image in the reply. It has no `text`, so a reader can join every block's `text`. */
export type ImageContent = StepImage & { type: "image"; text?: undefined };

/** The reply: the steps' text first, then their images. */
export interface ToolResult {
  content: [TextContent, ...ImageContent[]];
  isError?: boolean;
}

export interface EngineOptions {
  commands?: Registry;
  maxOutputChars?: number;
  maxCallMs?: number;
}

export async function callTool(
  context: EngineContext,
  name: string,
  args: Record<string, unknown> | undefined,
  options: EngineOptions = {},
): Promise<ToolResult> {
  if (name !== BROWSER_TOOL.name) return result(`unknown tool ${name}`, true);
  const text = typeof args?.commands === "string" ? args.commands : "";
  const { commands = COMMANDS, maxOutputChars = MAX_OUTPUT_CHARS, maxCallMs = MAX_CALL_MS } = options;
  const { output, failure, images } = await runSteps(context, commands, text, maxCallMs);
  const reply = result(capOutput(output, failure, maxOutputChars), failure !== undefined);
  reply.content.push(...images.map((image): ImageContent => ({ type: "image", ...image })));
  return reply;
}

interface Step {
  line: string;
  command: ParsedCommand;
}

/** A piece of the output, on lines of its own: a step's `✓` line, or what it gave. */
interface OutputBlock {
  text: string;
  /** How to read on, if the cap leaves only the first `shown` characters of `text`. */
  readOn?: StepOutput["readOn"];
}

async function runSteps(
  engine: EngineContext,
  commands: Registry,
  text: string,
  maxCallMs: number,
): Promise<{ output: OutputBlock[]; failure?: string; images: StepImage[] }> {
  const deadline = Date.now() + maxCallMs;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  if (lines.length === 0) {
    return { output: [], failure: "no command given. Pass `commands`, e.g. `help`.", images: [] };
  }

  const steps: Step[] = [];
  for (const [index, line] of lines.entries()) {
    try {
      steps.push({ line, command: parseCommandLine(line, (n) => commands.get(n)) });
    } catch (error) {
      // Only the first word is shown: an unparsed line can't tell secret arguments apart.
      const name = ellipsize(line.split(/\s/, 1)[0]!, MAX_LABEL_CHARS);
      const failure = `✗ line ${index + 1} of ${lines.length} is malformed: ${name}\n` +
        `${ellipsize(message(error), MAX_ERROR_CHARS)}\nNo steps ran.`;
      return { output: [], failure, images: [] };
    }
  }

  const output: OutputBlock[] = [];
  const images: StepImage[] = [];
  for (const [index, step] of steps.entries()) {
    const notRun = steps.length - index;
    const notRunNote = `${notRun} step${notRun === 1 ? "" : "s"} did not run.`;
    // No one is waiting for the answer: don't act for an App that has gone.
    if (engine.session.ended) return { output, failure: `✗ the App disconnected. ${notRunNote}`, images };
    if (index > 0 && Date.now() >= deadline) {
      const failure = `✗ the call ran for its limit of ${maxCallMs / 1000} s. ${notRunNote}
` +
        "Send the rest in another call.";
      return { output, failure, images };
    }
    const spec = commands.get(step.command.name)!;
    const label = ellipsize(describeStep(step.command, spec), MAX_LABEL_CHARS);
    let stepOutput: Awaited<ReturnType<typeof spec.run>>;
    try {
      stepOutput = await spec.run({ engine, commands }, step.command);
    } catch (error) {
      const notRun = steps.length - index - 1;
      const tail = notRun > 0 ? `\n${notRun} later step${notRun === 1 ? "" : "s"} did not run.` : "";
      // The error is written never to repeat the step's typed text; this makes sure.
      const reason = redact(message(error), secretsOf(step.command, spec));
      return { output, failure: failedStep(index, steps.length, label, reason) + tail, images };
    }
    output.push({ text: `✓ ${label}` });
    const { text: stepText, image, readOn }: StepOutput = typeof stepOutput === "object" ? stepOutput : { text: stepOutput || "" };
    // A form sent with GET puts the text in the URL the step reports: it shows as *** there too.
    if (stepText) output.push({ text: redact(stepText, secretsOf(step.command, spec)), readOn });
    if (image && images.length < MAX_CALL_IMAGES) images.push(image);
    else if (image) output.push({ text: `[image not sent: one call sends at most ${MAX_CALL_IMAGES} images]` });
  }
  return { output, images };
}

function failedStep(index: number, total: number, label: string, error: string): string {
  const head = total === 1 ? `✗ ${label}` : `✗ step ${index + 1} of ${total} failed: ${label}`;
  return `${head}\n${ellipsize(error, MAX_ERROR_CHARS)}`;
}

/** Joins the output, cutting the steps' part so that the failure and the note always fit. */
function capOutput(output: OutputBlock[], failure: string | undefined, max: number): string {
  const tail = failure === undefined ? [] : [failure];
  const shown = output.map((block) => block.text).join("\n");
  const join = (...parts: string[]) => [...parts, ...tail].filter((p) => p !== "").join("\n");
  const full = join(shown);
  if (full.length <= max) return full;

  // The note depends on where the cut falls: cut further back until both fit.
  for (let room = Math.min(max, shown.length); ; ) {
    const kept = cutAtLineBreak(shown, room);
    const next = readOnFrom(output, kept.length);
    const note =
      `[output cut at ${max.toLocaleString("en-US")} characters: ${(shown.length - kept.length).toLocaleString("en-US")} more not shown` +
      `${next === undefined ? "" : `. Read on from there with ${next}`}]`;
    const capped = join(kept, note);
    if (capped.length <= max || room === 0) return capped;
    room = Math.max(0, room - (capped.length - max));
  }
}

/** How to read on when only the first `end` characters of the output are shown: undefined unless the cut is in a step's part of a longer read. */
function readOnFrom(output: OutputBlock[], end: number): string | undefined {
  let start = 0;
  for (const { text, readOn } of output) {
    // A cut at the line break before this block shows none of it, but all of the step's `✓` line.
    if (end < start + text.length) return end >= start - 1 ? readOn?.(Math.max(0, end - start)) : undefined;
    start += text.length + 1;
  }
  return undefined;
}

/** The start of `text`, at most `max` characters, ending at a line break if one is near. */
function cutAtLineBreak(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const lineEnd = text.lastIndexOf("\n", max);
  if (lineEnd > max / 2) end = lineEnd;
  // Don't split a surrogate pair.
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  return text.slice(0, end);
}

function ellipsize(text: string, max: number): string {
  return text.length <= max ? text : `${cutAtLineBreak(text, max - 1)}…`;
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

const result = (text: string, isError: boolean): ToolResult => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError } : {}),
});
