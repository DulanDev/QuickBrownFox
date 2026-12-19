/**
 * The Markdown an agent reads with `get markdown`: the blocks the page walk
 * found (`markdown-walk.ts`), written as text.
 *
 * Nothing here touches the DOM, so every rule can be tested on its own. What
 * the page wrote is escaped wherever Markdown would take it for formatting.
 * An unescaped `[` is therefore always one of ours, outside of code: a page
 * can't write a line that reads like one of the output's own notes.
 */
import { describeLink, MAX_LINK_URL_CHARS, redactUrl, type PartInside } from "@quickbrownfox/protocol";

/** A piece of a text. A plain string is the page's own text, as the page has it. */
export type Inline =
  | string
  | { kind: "code"; text: string }
  /** `url` is absolute, its secrets still in it: they are hidden here, in the text too. */
  | { kind: "link"; url: string; children: Inline[] }
  | { kind: "image"; alt: string }
  /** An iframe. What is in it is not read. */
  | { kind: "frame"; name: string }
  | { kind: "break" };

export type Block =
  | { kind: "paragraph"; inline: Inline[] }
  /** `level` is 1 to 6. */
  | { kind: "heading"; level: number; inline: Inline[] }
  | { kind: "list"; items: ListItem[] }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "code"; text: string; language?: string }
  /** Without a `header` the table gets an empty one, as Markdown has no table without. */
  | { kind: "table"; header?: TableCell[]; rows: TableCell[][] };

export interface ListItem {
  /** What the item starts with: `-`, or its number, such as `3.`. */
  marker: string;
  blocks: Block[];
}

export type TableCell = Block[];

/** The blocks as Markdown, an empty line between each two. One that holds nothing is left out. */
export function writeMarkdown(blocks: readonly Block[]): string {
  return blocks.map(writeBlock).filter((text) => text !== "").join("\n\n");
}

function writeBlock(block: Block): string {
  switch (block.kind) {
    case "paragraph":
      return writeText(block.inline).split("\n").map(escapeLineStart).join("\n");
    case "heading": {
      const text = writeText(block.inline, { oneLine: true });
      // Signs at the end of a heading would be taken for its closing ones.
      return text === "" ? "" : `${"#".repeat(block.level)} ${text.replace(/(^| )(#+)$/, "$1\\$2")}`;
    }
    case "list":
      return block.items.map(writeItem).filter((text) => text !== "").join("\n");
    case "quote": {
      const text = writeMarkdown(block.blocks);
      return text === "" ? "" : prefixLines(text, "> ");
    }
    case "code":
      return writeCode(block.text, block.language);
    case "table":
      return writeTable(block.header, block.rows);
  }
}

function writeItem({ marker, blocks }: ListItem): string {
  let text = "";
  let last: Block | undefined;
  for (const block of blocks) {
    const written = writeBlock(block);
    if (written === "") continue;
    // A list can follow its item's text at once, but for a numbered one that starts later than at 1.
    const close = last?.kind === "paragraph" && block.kind === "list" && /^(- |1\. )/.test(written);
    text += (last === undefined ? "" : close ? "\n" : "\n\n") + written;
    last = block;
  }
  const indent = " ".repeat(marker.length + 1);
  return text === "" ? "" : `${marker} ${prefixLines(text, indent).slice(indent.length)}`;
}

function prefixLines(text: string, prefix: string): string {
  return text.split("\n").map((line) => (line === "" ? prefix.trimEnd() : prefix + line)).join("\n");
}

/** Code as it is, between fences longer than any run of backticks in it, so that nothing in it can end it. */
function writeCode(code: string, language = ""): string {
  const text = codeLines(code).join("\n");
  if (text === "") return "";
  const fence = "`".repeat(Math.max(2, ...backtickRuns(text)) + 1);
  return `${fence}${/^[\w+#.-]{1,20}$/.test(language) ? language : ""}\n${text}\n${fence}`;
}

/** The lines of a code block, without the empty ones around them. */
function codeLines(code: string): string[] {
  return code.replace(/\r\n?/g, "\n").replace(/^(?:[^\S\n]*\n)+/, "").trimEnd().split("\n");
}

function backtickRuns(text: string): number[] {
  return (text.match(/`+/g) ?? []).map((run) => run.length);
}

function writeTable(header: readonly TableCell[] = [], rows: readonly TableCell[][]): string {
  const head = header.map(writeCell);
  const body = rows.map((row) => row.map(writeCell)).filter((row) => row.some((cell) => cell !== ""));
  if (body.length === 0 && head.every((cell) => cell === "")) return "";
  const width = Math.max(head.length, ...body.map((row) => row.length));
  const line = (cells: readonly string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  return [line(head), line(Array<string>(width).fill("---")), ...body.map(line)].join("\n");
}

/** A cell's blocks on one line, `<br>` between them. */
function writeCell(blocks: TableCell): string {
  return blocks.map(writeInCell).filter((text) => text !== "").join("<br>");
}

function writeInCell(block: Block): string {
  switch (block.kind) {
    case "paragraph":
    case "heading":
      return writeText(block.inline, { inCell: true });
    case "list":
      return block.items
        .map(({ marker, blocks }) => [marker, writeCell(blocks)])
        .filter(([, text]) => text !== "")
        .map((item) => item.join(" "))
        .join("<br>");
    case "quote":
      return writeCell(block.blocks);
    case "code":
      return codeLines(block.text).map((line) => writeText([{ kind: "code", text: line }], { inCell: true })).join("<br>");
    case "table":
      return [block.header ?? [], ...block.rows]
        .map((row) => row.map(writeCell).filter((text) => text !== "").join(" "))
        .filter((text) => text !== "")
        .join("<br>");
  }
}

/** Where a text goes, which says what it must not hold. */
interface Place {
  /** Between our own `[` and `]`, such as in a link's text: a `]` would end it, and no link can be in it. */
  inBrackets?: boolean;
  /** In a table cell: a `|` would end it, and it has one line. */
  inCell?: boolean;
  /** A line break is a space. */
  oneLine?: boolean;
}

/** Pieces of text as Markdown, with no white space around them. */
function writeText(inline: readonly Inline[], place: Place = {}): string {
  return writePieces(trimBreaks(joinPieces(inline)), place).trim();
}

/** As `writeText`, but with one space left where white space was at either end. */
function writePieces(inline: readonly Inline[], place: Place): string {
  let out = "";
  /** The last thing written is a line break. */
  let broken = false;
  /** Adds text, with one space at most where two pieces meet, and none at the start of a line. */
  const add = (text: string) => {
    const added = broken || /\s$/.test(out) ? text.trimStart() : text;
    out += added;
    if (added !== "") broken = false;
  };
  /** Adds something of ours that starts with `[`: a `!` before it would make it an image. */
  const addBracket = (text: string) => {
    if (out.endsWith("!")) out = `${out.slice(0, -1)}\\!`;
    add(text);
  };
  for (const piece of inline) {
    if (typeof piece === "string") {
      const text = escapeText((place.inBrackets ? redactUrl(piece) : piece).replace(/\s+/g, " "), place);
      // After `![alt]` or `[iframe]`, text in parentheses would make a link of it.
      add(out.endsWith("]") && /^[(:]/.test(text) ? `\\${text}` : text);
    } else if (piece.kind === "code") {
      const text = (place.inBrackets ? redactUrl(piece.text) : piece.text).replace(/\s+/g, " ");
      const code = writeCodeSpan(text.trim(), place);
      add(`${/^\s/.test(text) ? " " : ""}${code}${/\s$/.test(text) && code !== "" ? " " : ""}`);
    } else if (piece.kind === "link") {
      const text = writePieces(joinPieces(piece.children), { ...place, inBrackets: true });
      const url = writeUrl(piece.url);
      if (place.inBrackets || url.length > MAX_LINK_URL_CHARS) add(text);
      else if (text.trim() === "") add(`<${url}>`);
      else {
        if (/^\s/.test(text)) add(" ");
        addBracket(`[${text.trim()}](${url})${/\s$/.test(text) ? " " : ""}`);
      }
    } else if (piece.kind === "image") {
      const alt = (place.inBrackets ? redactUrl(piece.alt) : piece.alt).replace(/\s+/g, " ").trim();
      if (alt !== "") add(`![${escapeText(alt, { ...place, inBrackets: true })}]`);
    } else if (piece.kind === "frame") {
      const name = piece.name.replace(/\s+/g, " ").trim();
      addBracket(name === "" ? "[iframe]" : `[iframe "${escapeText(name, { ...place, inBrackets: true })}"]`);
    } else if (place.inBrackets || place.oneLine) {
      add(" ");
    } else if (!broken) {
      // A break in Markdown is two spaces at the end of the line.
      out = `${out.trimEnd()}${place.inCell ? "<br>" : "  \n"}`;
      broken = true;
    }
  }
  return out;
}

/** The pieces with texts that touch made one, and code that touches: two spans of it would run into each other. */
function joinPieces(inline: readonly Inline[]): Inline[] {
  const joined: Inline[] = [];
  for (const piece of inline) {
    const last = joined.at(-1);
    if (piece === "") continue;
    if (typeof piece === "string" && typeof last === "string") joined[joined.length - 1] = last + piece;
    else if (typeof piece === "object" && piece.kind === "code" && typeof last === "object" && last.kind === "code") {
      joined[joined.length - 1] = { kind: "code", text: last.text + piece.text };
    } else joined.push(piece);
  }
  return joined;
}

/** The pieces without the line breaks at either end, which break nothing. */
function trimBreaks(inline: readonly Inline[]): readonly Inline[] {
  const says = (piece: Inline) => (typeof piece === "string" ? piece.trim() !== "" : piece.kind !== "break");
  return inline.slice(Math.max(0, inline.findIndex(says)), inline.findLastIndex(says) + 1);
}

/**
 * The longest code written as code within a text. A part of the Markdown
 * never starts inside such code (`unitStart`), so a part must have room for it.
 */
const MAX_CODE_SPAN_CHARS = 500;

/** Code within a text, between marks of a length it does not hold. */
function writeCodeSpan(code: string, place: Place): string {
  if (code === "") return "";
  if (code.length > MAX_CODE_SPAN_CHARS) return escapeText(code, place);
  // Markdown has no way to write a `\` and then a `|` as code in a table.
  if (place.inCell && code.includes("\\|")) return escapeText(code, place);
  const runs = backtickRuns(code);
  let mark = "`";
  while (runs.includes(mark.length)) mark += "`";
  const pad = /^`|`$/.test(code) ? " " : "";
  return mark + pad + (place.inCell ? code.replaceAll("|", "\\|") : code) + pad + mark;
}

/** A link's URL as `get links` writes it, and with nothing in it that would end the link or its table cell. */
function writeUrl(url: string): string {
  const written = describeLink({ text: "", url: redactUrl(url) }).replaceAll("`", "%60").replaceAll("|", "%7C");
  return hasBalancedParentheses(written) ? written : written.replaceAll("(", "%28").replaceAll(")", "%29");
}

function hasBalancedParentheses(text: string): boolean {
  let open = 0;
  for (const char of text) {
    if (char === "(") open++;
    else if (char === ")" && --open < 0) return false;
  }
  return open === 0;
}

/**
 * The page's text with a `\` before each sign that Markdown would take for
 * formatting where it stands. Signs that mean something only at the start of
 * a line are left to `escapeLineStart`.
 */
function escapeText(text: string, { inBrackets, inCell }: Place): string {
  return text.replace(/[\\`*[\]<&~|]|_+/g, (sign, at: number) => {
    const before = text[at - 1] ?? "";
    const after = text[at + sign.length] ?? "";
    switch (sign[0]) {
      case "\\":
        // Not before a letter or digit, where it means nothing: a Windows path stays as it is.
        return isWordCharacter(after) ? sign : "\\\\";
      case "_":
        return isWordCharacter(before) && isWordCharacter(after) ? sign : "\\_".repeat(sign.length);
      case "]":
        return inBrackets ? "\\]" : sign;
      case "|":
        return inCell ? "\\|" : sign;
      case "<":
        return /^[a-z/!?]?$/i.test(after) ? "\\<" : sign;
      case "&":
        return /^&#?\w+;/.test(text.slice(at, at + 40)) ? "\\&" : sign;
      default:
        return `\\${sign}`;
    }
  });
}

/** An `_` between two of these is part of a name, as in `snake_case`. */
function isWordCharacter(char: string): boolean {
  return /^[\p{L}\p{N}]$/u.test(char);
}

/**
 * A line of text with a `\` before the sign that would make it a heading, a
 * quote, a list's item, a table's row, or the line under a heading or a table's header.
 */
function escapeLineStart(line: string): string {
  return line
    .replace(/^(?=#{1,6}(?:\s|$)|>|\||[-+](?:\s|$)|[-=:|\s]+$)(?=\S)/, "\\")
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
}

/** The longest line or header that `blockAround` gives: a longer one could fill the output by itself. */
const MAX_OPENING_CHARS = 1_000;

/** What may stand before a block on its line: the marks of the quotes and lists it is in. */
const MARKS = /^(?:>(?: |$)|\s+|- |\d{1,9}\. )*/;

/**
 * The code block or table that goes on at `at` in what `writeMarkdown` wrote:
 * a line there that looks like a fence or a row is one, as a page's own would
 * be escaped.
 */
export function blockAround(markdown: string, at: number): PartInside | undefined {
  // A part that starts with a line break starts with the line after it.
  const from = markdown[at] === "\n" ? at + 1 : at;
  let block: { kind: "code"; opening: string; fence: string } | { kind: "table"; lines: string[] } | undefined;
  let start = 0;
  for (const line of markdown.slice(0, lineEnd(markdown, from)).split("\n")) {
    const marks = MARKS.exec(line)![0];
    const rest = line.slice(marks.length);
    // The line that `from` is on is the last one here.
    const isLast = start + line.length >= from;
    if (block?.kind === "code") {
      if (isLast) return { kind: "code", ...openingOf([block.opening]) };
      if (rest === block.fence) block = undefined;
    } else {
      const fence = /^(`{3,})[^`]*$/.exec(rest)?.[1];
      if (fence !== undefined) {
        block = { kind: "code", opening: indented(marks) + rest, fence };
        if (isLast && from > start) return { kind: "code", ...openingOf([block.opening]) };
      } else if (rest.startsWith("|")) {
        const lines: string[] = block?.lines ?? [];
        if (isLast) return lines.length === 0 && from === start ? undefined : { kind: "table", ...openingOf(lines) };
        if (lines.length < 2) lines.push(indented(marks) + rest);
        block = { kind: "table", lines };
      } else {
        block = undefined;
      }
    }
    start += line.length + 1;
  }
  return undefined;
}

function openingOf(lines: readonly string[]): { opening?: string } {
  const opening = lines.join("\n");
  return opening === "" || opening.length > MAX_OPENING_CHARS ? {} : { opening };
}

/** The marks as they are on a block's later lines: a list's mark is only on the first. */
function indented(marks: string): string {
  return marks.replace(/[^>]/g, " ");
}

function lineEnd(text: string, at: number): number {
  const end = text.indexOf("\n", at);
  return end === -1 ? text.length : end;
}

/**
 * Where what stands at `at` starts in what `writeMarkdown` wrote, if it can't
 * be read without its start: code within a text, or a sign and the `\` that
 * escapes it. Else `at` itself. What follows the start would otherwise read as
 * our own, such as a note in brackets.
 */
export function unitStart(markdown: string, at: number): number {
  if (at <= 0 || at >= markdown.length || blockAround(markdown, at)?.kind === "code") return at;
  for (let i = markdown.lastIndexOf("\n", at - 1) + 1; i < at; ) {
    let end = i + 1;
    if (markdown[i] === "\\") end = i + 2;
    else if (markdown[i] === "`") {
      const mark = /^`+/.exec(markdown.slice(i, i + MAX_CODE_SPAN_CHARS))![0];
      const rest = markdown.slice(i + mark.length, lineEnd(markdown, i));
      const close = new RegExp(`(?<!\`)${mark}(?!\`)`).exec(rest);
      end = i + mark.length + (close === null ? 0 : close.index + mark.length);
    }
    if (end > at) return i;
    i = end;
  }
  return at;
}
