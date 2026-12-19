/**
 * The Markdown an agent reads with `get markdown`: the blocks the page walk
 * found (`markdown-walk.ts`), written as text.
 *
 * Nothing here touches the DOM, so every rule can be tested on its own. What
 * the page wrote is escaped wherever Markdown would take it for formatting.
 * An unescaped `[` is therefore always one of ours, outside of code: a page
 * can't write a line that reads like one of the output's own notes.
 */
import { describeLink, MAX_LINK_URL_CHARS, redactUrl } from "@quickbrownfox/protocol";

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
  /** In a link's text: no link in it, and a `]` would end it. */
  inLink?: boolean;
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
  /** Adds text, with one space at most where two pieces meet, and none at the start of a line. */
  const add = (text: string) => {
    out += /(\s|<br>)$/.test(out) ? text.trimStart() : text;
  };
  /** Adds something of ours that starts with `[`: a `!` before it would make it an image. */
  const addBracket = (text: string) => {
    if (out.endsWith("!")) out = `${out.slice(0, -1)}\\!`;
    add(text);
  };
  for (const [i, piece] of inline.entries()) {
    if (typeof piece === "string") {
      const text = escapeText((place.inLink ? redactUrl(piece) : piece).replace(/\s+/g, " "), place);
      const before = inline[i - 1];
      // After `![alt]` or `[iframe]`, text in brackets would make a link of it.
      const makesLink = typeof before === "object" && (before.kind === "image" || before.kind === "frame") && /^[(:]/.test(text);
      add(makesLink ? `\\${text}` : text);
    } else if (piece.kind === "code") {
      const text = (place.inLink ? redactUrl(piece.text) : piece.text).replace(/\s+/g, " ");
      const code = writeCodeSpan(text.trim(), place);
      add(`${/^\s/.test(text) ? " " : ""}${code}${/\s$/.test(text) && code !== "" ? " " : ""}`);
    } else if (piece.kind === "link") {
      const text = writePieces(joinPieces(piece.children), { ...place, inLink: true });
      const url = writeUrl(piece.url);
      if (place.inLink || url.length > MAX_LINK_URL_CHARS) add(text);
      else if (text.trim() === "") add(`<${url}>`);
      else {
        if (/^\s/.test(text)) add(" ");
        addBracket(`[${text.trim()}](${url})${/\s$/.test(text) ? " " : ""}`);
      }
    } else if (piece.kind === "image") {
      const alt = (place.inLink ? redactUrl(piece.alt) : piece.alt).replace(/\s+/g, " ").trim();
      if (alt !== "") add(`![${escapeText(alt, { ...place, inLink: true })}]`);
    } else if (piece.kind === "frame") {
      const name = piece.name.replace(/\s+/g, " ").trim();
      addBracket(name === "" ? "[iframe]" : `[iframe "${escapeText(name, { ...place, inLink: true })}"]`);
    } else if (place.inLink || place.oneLine) {
      add(" ");
    } else if (!/(\n|<br>)$/.test(out)) {
      // A break in Markdown is two spaces at the end of the line.
      out = `${out.trimEnd()}${place.inCell ? "<br>" : "  \n"}`;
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

/** Code within a text, between marks of a length it does not hold. */
function writeCodeSpan(code: string, place: Place): string {
  if (code === "") return "";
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
function escapeText(text: string, { inLink, inCell }: Place): string {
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
        return inLink ? "\\]" : sign;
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
