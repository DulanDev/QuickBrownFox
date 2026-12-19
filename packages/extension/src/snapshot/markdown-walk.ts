/**
 * A page as Markdown, for `get markdown`: the walk that finds its headings,
 * lists, tables and so on, which `markdown.ts` writes. Runs in the page.
 *
 * It goes through the page as the Snapshot does (`walk.ts`): what is hidden is
 * left out, and shadow roots and slots are read where the page renders them.
 * Form fields are left out with their values. Text typed into an editor
 * (`contenteditable`) is there, as it is in `get text`.
 */
import { getRole } from "dom-accessibility-api";
import { shownLinkUrl } from "./links.ts";
import { writeMarkdown, type Block, type Inline, type ListItem, type TableCell } from "./markdown.ts";
import { renderedChildren, renderedElementChildren, renderedElements } from "./rendered.ts";
import { hidesContents, isInvisible, isShown, nodeOf } from "./walk.ts";

export interface PageMarkdown {
  text: string;
  /** What was read: the element asked for, the page's one main part, or the whole page. */
  read: "target" | "main" | "page";
  /** For a whole page: how many main parts it marks, when that is why it was read whole. 0 if none has any content. */
  mainParts?: number;
}

/** One element as Markdown. Empty if it is hidden. */
export function elementMarkdown(element: Element): PageMarkdown {
  return { text: markdownOf(element), read: "target" };
}

/** The page's main part as Markdown: its one `<main>`, or else its one `<article>`, or else all of it. */
export function pageMarkdown(doc: Document): PageMarkdown {
  const root = doc.body ?? doc.documentElement;
  let mainParts = 0;
  for (const role of ["main", "article"]) {
    const marked = isShown(root) ? outermost(root, role) : [];
    const [only] = marked;
    if (only === undefined) continue;
    if (marked.length > 1) {
      mainParts = marked.length;
      break;
    }
    const text = markdownOf(only);
    if (text !== "") return { text, read: "main" };
  }
  return { text: markdownOf(root), read: "page", mainParts };
}

/** The elements of that role shown in `root`, but not those inside another one. */
function outermost(root: Element, role: string): Element[] {
  return renderedElements(root, (e) => !hidesContents(e) && getRole(e) !== role).filter(
    (e) => getRole(e) === role && !hidesContents(e) && !isInvisible(e),
  );
}

function markdownOf(element: Element): string {
  if (!isShown(element)) return "";
  const out = new Blocks();
  walkElement(element, out, false);
  return writeMarkdown(out.done());
}

/** The blocks found so far, and the text that runs on at their end. */
class Blocks {
  readonly blocks: Block[] = [];
  /** The text no block holds yet: it becomes a paragraph once a block follows. */
  open: Inline[] = [];

  add(...inline: Inline[]): void {
    this.open.push(...inline);
  }

  /** Two line breaks with nothing between them end the paragraph. */
  addBreak(): void {
    const last = this.open.findLast((piece) => typeof piece !== "string" || piece.trim() !== "");
    if (typeof last === "object" && last.kind === "break") this.endParagraph();
    else this.open.push({ kind: "break" });
  }

  endParagraph(): void {
    if (this.open.length > 0) this.blocks.push({ kind: "paragraph", inline: this.open });
    this.open = [];
  }

  push(...blocks: Block[]): void {
    this.endParagraph();
    this.blocks.push(...blocks);
  }

  done(): Block[] {
    this.endParagraph();
    return this.blocks;
  }
}

/** Form fields, whose values are never read here, and elements whose contents show only in browsers without them. */
const LEFT_OUT = new Set(["input", "textarea", "select", "option", "optgroup", "datalist", "progress", "meter", "audio", "video", "canvas"]);
/** Parts of an SVG image that are never drawn as they stand. */
const NOT_DRAWN = new Set(["title", "desc", "metadata", "defs", "symbol"]);
/** Elements that show their text as code. */
const CODE = new Set(["code", "kbd", "samp", "tt"]);

function isLeftOut(element: Element): boolean {
  return LEFT_OUT.has(element.localName) || (element instanceof SVGElement && NOT_DRAWN.has(element.localName));
}

/** What an element holds, as blocks. */
function blocksIn(element: Element): Block[] {
  const out = new Blocks();
  walkChildren(element, out, false);
  return out.done();
}

/** `code` is true inside an element that shows its text as code. */
function walkChildren(parent: Element, out: Blocks, code: boolean): void {
  const shown = !isInvisible(parent);
  const keepsLines = shown && preservesLines(parent);
  for (const child of renderedChildren(parent)) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      walkElement(child as Element, out, code);
    } else if (child.nodeType === Node.TEXT_NODE && shown) {
      const text = child.textContent ?? "";
      for (const [i, line] of (keepsLines ? text.split("\n") : [text]).entries()) {
        if (i > 0) out.addBreak();
        out.add(code ? { kind: "code", text: line } : line);
      }
    }
  }
}

function walkElement(element: Element, out: Blocks, code: boolean): void {
  // An image map's area has no box of its own, so it would read as hidden.
  if (element instanceof HTMLAreaElement) {
    const url = shownLinkUrl(element);
    if (url !== undefined) out.add(" ", { kind: "link", url, children: [nameOf(element)] }, " ");
    return;
  }
  if (hidesContents(element) || isLeftOut(element)) return;
  if (element.localName === "br") return out.addBreak();

  const flow = flowOf(element);
  if (flow === "block") out.endParagraph();
  // A box within a text, such as a button or a table's cell, stands apart from the text beside it.
  if (flow === "box") out.add(" ");
  walkShown(element, out, code);
  if (flow === "block") out.endParagraph();
  if (flow === "box") out.add(" ");
}

function walkShown(element: Element, out: Blocks, code: boolean): void {
  if (element instanceof HTMLIFrameElement || element instanceof HTMLFrameElement) {
    if (!isInvisible(element)) out.push({ kind: "paragraph", inline: [{ kind: "frame", name: nameOf(element) }] });
    return;
  }
  if (isCodeBlock(element)) return out.push({ kind: "code", text: codeIn(element), language: languageOf(element) });

  const url = shownLinkUrl(element);
  if (url !== undefined) return walkLink(element, url, out, code);

  const role = getRole(element);
  if (role === "img" || role === "image") {
    if (!isInvisible(element)) out.add({ kind: "image", alt: nameOf(element) });
  } else if (element instanceof SVGSVGElement) {
    walkDrawing(element, out, code);
  } else if (role === "heading") {
    out.push({ kind: "heading", level: headingLevel(element), inline: inlineIn(element) });
  } else if (role === "blockquote" || element.localName === "blockquote") {
    out.push({ kind: "quote", blocks: blocksIn(element) });
  } else if (role === "list") {
    out.push({ kind: "list", items: itemsIn(element) });
  } else if (element.localName === "dl" && element.querySelector("dt") !== null) {
    out.push({ kind: "list", items: definitionsIn(element) });
  } else if (role !== null && TABLE_ROLES.has(role)) {
    walkTable(element, out);
  } else {
    walkChildren(element, out, code || CODE.has(element.localName));
  }
}

/**
 * How an element stands in the text around it: it runs on with it, as a box
 * within a line, or as a block of its own.
 */
function flowOf(element: Element): "inline" | "box" | "block" {
  const display = styleOf(element)?.display ?? "inline";
  if (display === "inline" || display === "contents" || display.startsWith("ruby")) return "inline";
  return display.startsWith("inline") || display === "table-cell" ? "box" : "block";
}

/** The page shows the line breaks in the element's own text. */
function preservesLines(element: Element): boolean {
  const collapse = styleOf(element)?.whiteSpace ?? "";
  return /^(pre|break-spaces)/.test(collapse);
}

function styleOf(element: Element): CSSStyleDeclaration | undefined {
  return element.ownerDocument.defaultView?.getComputedStyle(element);
}

/** What an element holds as one text, such as a heading's. */
function inlineIn(element: Element): Inline[] {
  return blocksIn(element).flatMap((block) => [" ", ...inlineOf(block)]);
}

function inlineOf(block: Block): Inline[] {
  const all = (blocks: readonly Block[]) => blocks.flatMap((inner) => [" ", ...inlineOf(inner)]);
  switch (block.kind) {
    case "paragraph":
    case "heading":
      return block.inline;
    case "code":
      return [{ kind: "code", text: block.text }];
    case "quote":
      return all(block.blocks);
    case "list":
      return all(block.items.flatMap((item) => item.blocks));
    case "table":
      return all([block.header ?? [], ...block.rows].flat(2));
  }
}

/**
 * The element's accessible name, or "" if it may hold what a field holds: a
 * name can be made of the fields inside the element or the ones it points to.
 */
function nameOf(element: Element): string {
  const tree = element.getRootNode() as Document | ShadowRoot;
  const labels = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id === "" ? null : tree.getElementById(id)));
  const sources = [element, ...labels].filter((e) => e !== null);
  return sources.some((source) => renderedElements(source).some(isField)) ? "" : nodeOf(element).name;
}

function isField(element: Element): boolean {
  return ["input", "textarea", "select"].includes(element.localName) || (element instanceof HTMLElement && element.isContentEditable);
}

/**
 * A link. Around several blocks, as a card's is, it goes on the heading in it,
 * or else on its first text: the rest follows as it is.
 */
function walkLink(element: Element, url: string, out: Blocks, code: boolean): void {
  const inner = new Blocks();
  walkChildren(element, inner, code);
  const link = (children: Inline[]): Inline => ({ kind: "link", url, children });
  if (inner.blocks.length === 0) {
    // One that shows no text, such as an icon, has its name.
    out.add(link(writeMarkdown([{ kind: "paragraph", inline: inner.open }]) === "" ? [nameOf(element)] : inner.open));
    return;
  }
  const blocks = inner.done().filter((block) => writeMarkdown([block]) !== "");
  const texts = blocks.filter((block) => block.kind === "heading" || block.kind === "paragraph");
  const linked = texts.find((block) => block.kind === "heading") ?? texts[0];
  if (linked === undefined) out.push({ kind: "paragraph", inline: [link([nameOf(element)])] });
  else linked.inline = [link(linked.inline)];
  out.push(...blocks);
}

/** An inline SVG image: the text and links drawn in it, or else its name. */
function walkDrawing(element: Element, out: Blocks, code: boolean): void {
  const inner = new Blocks();
  walkChildren(element, inner, code);
  const blocks = inner.done();
  if (writeMarkdown(blocks) !== "") out.add(...blocks.flatMap((block) => [" ", ...inlineOf(block)]), " ");
  else if (!isInvisible(element)) out.add({ kind: "image", alt: nameOf(element) });
}

function headingLevel(element: Element): number {
  const level = Number(element.getAttribute("aria-level")) || Number(/^h([1-6])$/.exec(element.localName)?.[1]) || 2;
  return Math.min(6, Math.max(1, Math.round(level)));
}

/** A `<pre>`, or code that the page shows as a block with its own lines. */
function isCodeBlock(element: Element): boolean {
  return element.localName === "pre" || (CODE.has(element.localName) && flowOf(element) === "block" && preservesLines(element));
}

/** The text of a code block with its lines, without the buttons pages put in one. */
function codeIn(element: Element): string {
  let text = "";
  /** A block ended or started since the last text: the next is on a line of its own. */
  let newLine = false;
  const startLine = () => {
    if (newLine && text !== "" && !text.endsWith("\n")) text += "\n";
    newLine = false;
  };
  const visit = (parent: Element) => {
    const shown = !isInvisible(parent);
    for (const child of renderedChildren(parent)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const piece = child.textContent ?? "";
        if (!shown || piece === "") continue;
        if (!piece.startsWith("\n")) startLine();
        newLine = false;
        text += piece;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const inner = child as Element;
        if (hidesContents(inner) || isLeftOut(inner) || inner.localName === "button") continue;
        if (inner.localName === "br") {
          startLine();
          text += "\n";
          continue;
        }
        const block = flowOf(inner) === "block";
        newLine ||= block;
        visit(inner);
        newLine ||= block;
      }
    }
  };
  visit(element);
  return text;
}

/** The code's language, as the class names that highlighters use give it: `language-js`, `highlight-source-js`, `brush: js`. */
function languageOf(element: Element): string | undefined {
  const around = [element, element.querySelector("code"), element.parentElement];
  for (const at of around) {
    const language = /(?:^|\s)(?:lang(?:uage)?-|highlight-source-|brush: ?)([\w+#.-]+)/.exec(at?.getAttribute("class") ?? "")?.[1];
    if (language !== undefined) return language;
  }
  return undefined;
}

/**
 * The elements a list or a table is made of: those `isPart` says, also where
 * wrappers of no meaning stand between, and the others it holds.
 */
function partsOf(container: Element, isPart: (element: Element) => boolean): { element: Element; part: boolean }[] {
  return renderedElementChildren(container).flatMap((element) => {
    if (hidesContents(element)) return [];
    if (isPart(element)) return [{ element, part: true }];
    const role = getRole(element);
    const wraps = role === null || role === "generic" || role === "none" || role === "presentation" || role === "rowgroup";
    const enter = (e: Element) => !hidesContents(e) && !isPart(e) && !["list", "table", "grid", "treegrid"].includes(getRole(e) ?? "");
    return wraps && renderedElements(element, enter).some(isPart) ? partsOf(element, isPart) : [{ element, part: false }];
  });
}

/** An element's own blocks, as a part of a list or table that holds it. */
function blocksOf(element: Element): Block[] {
  const out = new Blocks();
  walkElement(element, out, false);
  return out.done();
}

function itemsIn(list: Element): ListItem[] {
  const parts = partsOf(list, (e) => getRole(e) === "listitem" || e.localName === "li");
  const step = list instanceof HTMLOListElement && list.reversed ? -1 : 1;
  let number = list instanceof HTMLOListElement ? (list.reversed && !list.hasAttribute("start") ? parts.filter((p) => p.part).length : list.start) : undefined;
  const items: ListItem[] = [];
  for (const { element, part } of parts) {
    const last = items.at(-1);
    // Something else in a list, such as a list that is not in an item, belongs to the item before it.
    if (!part && last !== undefined) {
      last.blocks.push(...blocksOf(element));
      continue;
    }
    if (number !== undefined && element instanceof HTMLLIElement && element.hasAttribute("value")) number = element.value;
    // Markdown has numbers of up to nine digits, from 0.
    const marker = number === undefined || number < 0 || number > 999_999_999 ? "-" : `${number}.`;
    items.push({ marker, blocks: part ? blocksIn(element) : blocksOf(element) });
    if (number !== undefined) number += step;
  }
  return items;
}

/** A `<dl>` as a list: each term with what is said of it on the next line. */
function definitionsIn(list: Element): ListItem[] {
  const items: ListItem[] = [];
  let previous = "";
  for (const { element } of partsOf(list, (e) => e.localName === "dt" || e.localName === "dd")) {
    const blocks = blocksIn(element);
    const last = items.at(-1);
    if (last === undefined || (element.localName === "dt" && previous !== "dt")) {
      items.push({ marker: "-", blocks });
    } else {
      const [before, after] = [last.blocks.at(-1), blocks[0]];
      if (previous === "dt" && before?.kind === "paragraph" && after?.kind === "paragraph") {
        before.inline = [...before.inline, { kind: "break" }, ...after.inline];
        blocks.shift();
      }
      last.blocks.push(...blocks);
    }
    previous = element.localName;
  }
  return items;
}

const TABLE_ROLES = new Set(["table", "grid", "treegrid"]);
const HEADER_ROLES = new Set(["columnheader", "rowheader"]);
const CELL_ROLES = new Set(["cell", "gridcell", ...HEADER_ROLES]);

/** A table's row, and what it holds: its cells, or whatever stands in for them. */
interface TableRow {
  element: Element;
  cells: Element[];
}

/**
 * A table, its caption before it. One that only lays out the page, as Hacker
 * News's does, is read as text instead, a line for each row.
 */
function walkTable(table: Element, out: Blocks): void {
  const parts = partsOf(table, (e) => getRole(e) === "row");
  const rows = parts
    .filter(({ part }) => part)
    .map(({ element }): TableRow => ({ element, cells: partsOf(element, (e) => CELL_ROLES.has(getRole(e) ?? "")).map((cell) => cell.element) }))
    .filter(({ cells }) => cells.length > 0);
  if (rows.length === 0) return walkChildren(table, out, false);

  for (const { element, part } of parts) if (!part) out.push(...blocksOf(element));
  if (isLayout(table, rows)) return out.push(...rows.flatMap(layoutRow));
  const lines = placeCells(rows);
  const header = isHeader(rows[0]!) ? lines.shift() : undefined;
  out.push({ kind: "table", header, rows: lines });
}

/** A row of a table that only lays out the page: one text if its cells hold no more than a text each. */
function layoutRow({ cells }: TableRow): Block[] {
  const blocks = cells.map(blocksIn);
  if (blocks.some((cell) => cell.length > 1 || (cell[0] !== undefined && cell[0].kind !== "paragraph"))) return blocks.flat();
  return [{ kind: "paragraph", inline: blocks.flat().flatMap((block) => [" ", ...inlineOf(block)]) }];
}

function isHeader({ element, cells }: TableRow): boolean {
  return element.parentElement?.localName === "thead" || cells.every((cell) => HEADER_ROLES.has(getRole(cell) ?? ""));
}

/** Whether a table says nothing of being one, and isn't as regular as data is. */
function isLayout(table: Element, rows: readonly TableRow[]): boolean {
  if (TABLE_ROLES.has(table.getAttribute("role") ?? "") || rows.some((row) => row.cells.some((cell) => HEADER_ROLES.has(getRole(cell) ?? "")))) return false;
  if (renderedElementChildren(table).some((e) => e.localName === "caption" || e.localName === "thead")) return false;
  const width = rows[0]!.cells.length;
  const regular = rows.every(({ cells }) => cells.length === width && cells.every((cell) => spanOf(cell).columns === 1 && spanOf(cell).rows === 1));
  return rows.length < 2 || width < 2 || !regular || rows.some(({ cells }) => cells.some((cell) => cell.querySelector("table") !== null));
}

/**
 * The rows' cells, each under its own column: a cell that spans several
 * columns or rows is in the first, with empty ones for the rest.
 */
function placeCells(rows: readonly TableRow[]): TableCell[][] {
  const placed: Map<number, TableCell>[] = [];
  /** For each column, up to which row a cell from above covers it. */
  const coveredTo = new Map<number, number>();
  for (const [y, { cells }] of rows.entries()) {
    const row = new Map<number, TableCell>();
    let x = 0;
    for (const cell of cells) {
      while ((coveredTo.get(x) ?? 0) > y) x++;
      const span = spanOf(cell);
      row.set(x, blocksIn(cell));
      for (let i = 0; i < span.columns; i++) coveredTo.set(x + i, y + span.rows);
      x += span.columns;
    }
    placed.push(row);
  }
  // Columns that no cell starts in are there only because a cell spans more than the table has.
  const columns = [...new Set(placed.flatMap((row) => [...row.keys()]))].sort((a, b) => a - b);
  return placed.map((row) => columns.map((x) => row.get(x) ?? []));
}

function spanOf(cell: Element): { columns: number; rows: number } {
  if (!(cell instanceof HTMLTableCellElement)) return { columns: 1, rows: 1 };
  // A row span of 0 is all the rows left.
  return { columns: cell.colSpan, rows: cell.rowSpan === 0 ? Number.MAX_SAFE_INTEGER : cell.rowSpan };
}
