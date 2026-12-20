/**
 * `--offset`: reading on in a page's text, a value or a list that is too long
 * for one output. A cut part ends with a note that has the exact command for
 * the next one. The extension cuts each part at its own cap, and the engine may
 * cut it again at the cap on the whole call: the note then starts from there,
 * so that nothing the agent did not see is skipped.
 *
 * A command that reads in parts has `OFFSET_FLAG`, checks it with `offsetOf`,
 * sends the offset to the extension and writes the answer with `describePart`.
 */
import { isReadOffset, type PartResult } from "@quickbrownfox/protocol";
import { describeStep, type StepOutput } from "./commands.ts";
import { ParseError, type CommandShape, type FlagSpec, type ParsedCommand } from "./parse.ts";

export const OFFSET_FLAG: FlagSpec = {
  name: "offset",
  value: "<n>",
  summary: "skip the first n characters, links or chosen options: reads on where an earlier part was cut",
};

/**
 * The step's `--offset`, if it has one. `name` is the command as errors name
 * it, such as `get text`, and `units` is what it counts, or undefined if it
 * takes no offset. Throws a `ParseError` for an offset that can't be.
 */
export function offsetOf({ name: command, flags: { offset } }: ParsedCommand, name: string, units: string | undefined): number | undefined {
  if (offset === undefined) return undefined;
  if (units === undefined) throw new ParseError(`${name}: takes no --offset. Run \`help ${command}\` for usage.`);
  const value = typeof offset === "string" && /^\d+$/.test(offset) ? Number(offset) : undefined;
  if (!isReadOffset(value)) {
    throw new ParseError(`${name}: --offset takes a whole number of ${units}, 0 or more, as digits only. Run \`help ${command}\` for usage.`);
  }
  return value;
}

/** A part the extension gave, and how to write about it. */
export interface Part extends PartResult {
  /** Lines of our own above the part, such as what was read. The offset does not count them. */
  head?: readonly string[];
  /** The part itself: a text, counted in characters, or a list's lines, counted in lines. */
  content: string | readonly string[];
  /** How much is left after it, counted the same way. */
  left: number;
  /** What to show when there is nothing at all, such as `(no links)`. */
  empty?: string;
  /** The note when something is left, such as `text cut at 3 characters: 1,234 more not shown`. */
  cutNote: string;
  /** How long the whole is, such as `the text is 1,234 characters long`. */
  describeWhole: (total: number) => string;
  /** More notes, shown last. */
  notes?: readonly string[];
}

/** The part as the step's output, with the command that reads on if something is left. */
export function describePart(command: ParsedCommand, spec: CommandShape, part: Part): StepOutput {
  const { content, left, offset: start, head = [] } = part;
  const asked = Number(command.flags.offset ?? 0);
  if (start === undefined && asked > 0) {
    // It ignored the offset: this is the start again, not the next part.
    throw new Error(
      "the QuickBrownFox add-on in Firefox is too old for --offset. Ask the user to update it in about:addons. " +
        "Until then, name a <target> to read a smaller part of the page.",
    );
  }
  const total = (start ?? 0) + content.length + left;
  if (asked > 0 && content.length === 0 && left === 0) return { text: `(nothing at offset ${asked}: ${part.describeWhole(total)})` };

  const body = typeof content === "string" ? content : content.join("\n");
  /** The way to read on after the first `read` units of the part, if there is more and the extension can. */
  const readOnAfter = (read: number): string | undefined =>
    start === undefined || start + read >= total ? undefined : nextCommand(command, spec, start + read);
  const lines = [...head, content.length === 0 ? (part.empty ?? "") : body];
  const headLength = head.reduce((length, line) => length + line.length + 1, 0);
  if (left > 0) {
    const next = readOnAfter(content.length);
    lines.push(`[${part.cutNote}${next === undefined ? "" : `. Read on with ${next}`}]`);
  }
  return { text: [...lines, ...(part.notes ?? [])].join("\n"), readOn: (shown) => readOnAfter(unitsShown(content, Math.max(0, shown - headLength))) };
}

/** How many of the content's characters, or of its whole lines, its first `shown` characters hold. */
function unitsShown(content: string | readonly string[], shown: number): number {
  if (typeof content === "string") return Math.min(shown, content.length);
  // An empty first line takes no characters: with none shown, it isn't either.
  if (shown === 0) return 0;
  let count = 0;
  let end = -1;
  for (const line of content) {
    end += 1 + line.length;
    if (end > shown) break;
    count++;
  }
  return count;
}

/** The longest command a note repeats: a full part and its notes must fit the cap on the whole call, whatever the target. */
const MAX_COMMAND_CHARS = 2_000;

/** The same command with another offset, to be read after `with`. */
function nextCommand(command: ParsedCommand, spec: CommandShape, offset: number): string {
  const line = describeStep({ ...command, flags: { ...command.flags, offset: String(offset) } }, spec);
  return line.length > MAX_COMMAND_CHARS ? `the same command and --offset ${offset}` : `\`${line}\``;
}
