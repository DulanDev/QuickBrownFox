/**
 * The command-line parser. One line is one step, such as
 * `fill e5 "John Smith" --submit` or `snapshot -i --depth 3`.
 *
 * Quoting:
 * - `"…"` groups words. Inside it, `\"` and `\\` stand for `"` and `\`;
 *   any other backslash stays as it is, so paths and regexes survive.
 * - `'…'` groups words and takes everything inside literally.
 * - Outside quotes, a backslash makes the next character literal.
 * - Quoted parts join the text next to them: `a"b c"` is `ab c`.
 * - A locator such as `getByRole('button', {name: 'Go'})` is one word, read as
 *   it is up to its closing parenthesis: the target parser reads its quotes.
 *
 * Flags:
 * - `--name`, `--name value`, `--name=value` and `-x` (a short name).
 * - A flag takes a value only if its command says so.
 * - A quoted word, a word after `--`, and a negative number are never flags.
 */

/** One word of a command line. */
export interface Token {
  text: string;
  /** True when any part of the word was quoted. */
  quoted: boolean;
}

export interface ArgSpec {
  name: string;
  required?: boolean;
  /** The step's output never shows this argument (typed text, for example). */
  secret?: boolean;
  /** Takes every remaining word. Only the last argument can be rest. */
  rest?: boolean;
}

export interface FlagSpec {
  /** The long name, used as `--name`. */
  name: string;
  /** A one-letter short name, used as `-x`. */
  short?: string;
  /** A placeholder such as `<n>`. A flag with one takes a value. */
  value?: string;
  /** The step's output never shows this flag's value (typed text, for example). */
  secret?: boolean;
  summary: string;
}

/** The shape of a command, as the parser needs it. */
export interface CommandShape {
  name: string;
  args?: readonly ArgSpec[];
  flags?: readonly FlagSpec[];
  /**
   * Checks the parsed arguments, before any step of the call runs.
   * Throws a `ParseError` to reject the line.
   */
  check?(command: ParsedCommand, lookup: (name: string) => CommandShape | undefined): void;
}

export interface ParsedCommand {
  name: string;
  /** Positional arguments, in order. A rest argument adds one entry per word. */
  args: string[];
  /** Flags by long name. A flag without a value is `true`. */
  flags: Record<string, string | true>;
}

export class ParseError extends Error {
  override name = "ParseError";
}

export function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  let text = "";
  let quoted = false;
  let inWord = false;
  let i = 0;

  const endWord = () => {
    if (inWord) tokens.push({ text, quoted });
    text = "";
    quoted = false;
    inWord = false;
  };

  while (i < line.length) {
    const char = line[i]!;
    if (/\s/.test(char)) {
      endWord();
      i++;
    } else if (char === '"' || char === "'") {
      const close = readQuoted(line, i);
      text += close.text;
      quoted = true;
      inWord = true;
      i = close.end;
    } else if (char === "(" && !quoted && /^getBy\w*$/.test(text)) {
      const close = readLocatorArgs(line, i, text);
      text += close.text;
      i = close.end;
    } else if (char === "\\" && i + 1 < line.length) {
      text += line[i + 1];
      inWord = true;
      i += 2;
    } else {
      text += char;
      inWord = true;
      i++;
    }
  }
  endWord();
  return tokens;
}

/** Reads the quoted part that opens at `start`, returning its text and the index after it. */
function readQuoted(line: string, start: number): { text: string; end: number } {
  const quote = line[start]!;
  let text = "";
  let i = start + 1;
  while (i < line.length) {
    const char = line[i]!;
    if (char === quote) return { text, end: i + 1 };
    if (quote === '"' && char === "\\" && (line[i + 1] === '"' || line[i + 1] === "\\")) {
      text += line[i + 1];
      i += 2;
    } else {
      text += char;
      i++;
    }
  }
  throw new ParseError(`unclosed ${quote} quote`);
}

/**
 * Reads a locator's parenthesised arguments as they are, from the `(` at
 * `start` to its matching `)`, skipping over quoted strings.
 */
function readLocatorArgs(line: string, start: number, name: string): { text: string; end: number } {
  let depth = 0;
  let quote: string | undefined;
  for (let i = start; i < line.length; i++) {
    const char = line[i]!;
    if (quote !== undefined) {
      if (char === "\\") i++;
      else if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "(") {
      depth++;
    } else if (char === ")" && --depth === 0) {
      return { text: line.slice(start, i + 1), end: i + 1 };
    }
  }
  throw new ParseError(`unclosed ( in ${name}(…)`);
}

/**
 * Parses one command line against the command it names.
 * `lookup` finds a command by name. Every error message says where to find usage.
 */
export function parseCommandLine(
  line: string,
  lookup: (name: string) => CommandShape | undefined,
): ParsedCommand {
  let tokens: Token[];
  try {
    tokens = tokenize(line);
  } catch (error) {
    if (error instanceof ParseError) throw new ParseError(`${error.message}. Run \`help\` for the syntax.`);
    throw error;
  }
  const [first, ...rest] = tokens;
  if (!first) throw new ParseError("empty command. Run `help` for the list of commands.");
  const command = lookup(first.text);
  if (!command) {
    throw unknownCommand(first.text);
  }

  const usage = ` Run \`help ${command.name}\` for usage.`;
  const fail = (message: string): never => {
    throw new ParseError(`${command.name}: ${message}.${usage}`);
  };
  const specs = command.flags ?? [];
  const args: string[] = [];
  const flags: Record<string, string | true> = {};
  let flagsEnded = false;

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (flagsEnded || !isFlag(token)) {
      args.push(token.text);
      continue;
    }
    if (token.text === "--") {
      flagsEnded = true;
      continue;
    }

    let spec: FlagSpec | undefined;
    let inline: string | undefined;
    if (token.text.startsWith("--")) {
      const body = token.text.slice(2);
      const eq = body.indexOf("=");
      const name = eq === -1 ? body : body.slice(0, eq);
      if (eq !== -1) inline = body.slice(eq + 1);
      spec = specs.find((f) => f.name === name);
    } else {
      spec = specs.find((f) => f.short !== undefined && f.short === token.text.slice(1));
    }
    if (!spec) {
      // A word starting with "-" may be typed text that missed its quotes: don't echo it
      // for a command that takes secrets.
      if (hasSecrets(command)) return fail('unknown flag. Quote an argument that starts with "-"');
      return fail(`unknown flag ${token.text.split("=")[0]}`);
    }
    const flag = spec;
    if (flag.name in flags) fail(`--${flag.name} given twice`);

    if (flag.value === undefined) {
      if (inline !== undefined) fail(`--${flag.name} takes no value`);
      flags[flag.name] = true;
    } else if (inline !== undefined) {
      flags[flag.name] = inline;
    } else {
      const next = rest[i + 1];
      if (!next || isFlag(next)) return fail(`--${flag.name} needs a value ${flag.value}`);
      flags[flag.name] = next.text;
      i++;
    }
  }

  const argSpecs = command.args ?? [];
  const takesRest = argSpecs.at(-1)?.rest === true;
  argSpecs.forEach((spec, index) => {
    if (spec.required && args[index] === undefined) fail(`missing <${spec.name}>`);
  });
  if (!takesRest && args.length > argSpecs.length) {
    // The extra words aren't echoed: they may be typed text that missed its quotes.
    fail(`too many arguments: expected at most ${argSpecs.length}`);
  }
  const parsed = { name: command.name, args, flags };
  command.check?.(parsed, lookup);
  return parsed;
}

export function unknownCommand(name: string): ParseError {
  return new ParseError(`unknown command "${name}". Run \`help\` for the list of commands.`);
}

function hasSecrets(command: CommandShape): boolean {
  return [...(command.args ?? []), ...(command.flags ?? [])].some((part) => part.secret);
}

function isFlag(token: Token): boolean {
  return !token.quoted && token.text.startsWith("-") && token.text.length > 1 && !/^-\d/.test(token.text);
}
