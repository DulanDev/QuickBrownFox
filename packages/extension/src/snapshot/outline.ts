/**
 * The Snapshot outline: the tree the page walk builds, the `-i` and
 * `--depth` cuts, and the text an agent reads, in the aria-snapshot style
 * (`- button "Go" [ref=e12]`, ADR 0003).
 *
 * Nothing here touches the DOM: a node holds its element only so that the
 * caller can hand out its Ref. So every rule can be tested on its own.
 */

/** One accessible element. */
export interface OutlineNode<E = Element> {
  /** Its ARIA role, such as `button` or `heading`. */
  role: string;
  /** Its accessible name, or "" if it has none. */
  name: string;
  /** A form field's value. */
  value?: string;
  /** States and properties, as written in the outline: `checked`, `level=2`. */
  props: string[];
  /** An element an agent can act on. It gets a Ref. */
  interactive: boolean;
  /** An iframe: the frame's own Snapshot goes under its line, so it has no children here. */
  frame?: true;
  element: E;
  children: OutlineChild<E>[];
}

/** A node, or a run of text. */
export type OutlineChild<E = Element> = OutlineNode<E> | string;

/** Roles that only hold other content: with no name and nothing in them, they say nothing. */
const CONTAINER_ROLES = new Set([
  "article",
  "blockquote",
  "cell",
  "columnheader",
  "definition",
  "figure",
  "gridcell",
  "group",
  "list",
  "listitem",
  "paragraph",
  "row",
  "rowgroup",
  "rowheader",
  "table",
  "term",
]);

/**
 * The outline without what only repeats itself, as real pages make a lot of:
 *
 * - A name that only repeats what a node holds is dropped. A table row or
 *   cell is named after all its content, so a layout table (Hacker News)
 *   would show its page twice. An interactive node keeps its name, as `-i`
 *   drops what it holds.
 * - A container that holds nothing and has no name (a spacer row) goes,
 *   and so does an unnamed row group, whose rows take its place.
 *
 * Locators and `find` keep the full names: this changes only what the
 * Snapshot writes. Run it before `keepInteractive`, so that a row whose name
 * goes is no longer a labelled ancestor.
 */
export function compactOutline<E>(children: readonly OutlineChild<E>[]): OutlineChild<E>[] {
  const kept: OutlineChild<E>[] = [];
  for (const child of children) {
    if (typeof child === "string") {
      kept.push(child);
      continue;
    }
    const inner = compactOutline(child.children);
    const node = { ...child, name: repeatsContent({ ...child, children: inner }) ? "" : child.name, children: inner };
    const plain = node.name === "" && node.props.length === 0 && node.value === undefined && !node.interactive && !node.frame;
    // A row group only groups rows: its rows say as much without it.
    if (plain && node.role === "rowgroup") kept.push(...inner);
    else if (!(plain && inner.length === 0 && CONTAINER_ROLES.has(node.role))) kept.push(node);
  }
  return kept;
}

/**
 * Whether a node's name only repeats what it holds, so says nothing new. An
 * interactive node's name always counts: `-i` drops what it holds.
 */
export function repeatsContent<E>(node: OutlineNode<E>): boolean {
  return !node.interactive && node.name !== "" && node.children.some((c) => typeof c !== "string") && isContentOf(node.name, node.children);
}

/**
 * Whether `name` is the text of `children`, white space aside, as a name
 * from content gives it: each child counts by its name, or by what it holds
 * when its own name is not part of the text (a name from a tooltip is not).
 */
function isContentOf<E>(name: string, children: readonly OutlineChild<E>[]): boolean {
  const target = squeeze(name);
  /** Where the children's text ends in `target`, if it runs on from `at`; -1 if it does not. */
  const match = (items: readonly OutlineChild<E>[], at: number): number => {
    for (const item of items) {
      if (at < 0) return at;
      if (typeof item === "string") {
        const text = squeeze(item);
        at = target.startsWith(text, at) ? at + text.length : -1;
        continue;
      }
      const own = squeeze(item.name);
      at = own !== "" && target.startsWith(own, at) ? at + own.length : match(item.children, at);
    }
    return at;
  };
  return match(children, 0) === target.length;
}

/** Text with all its white space taken out, for comparing. */
function squeeze(text: string): string {
  return text.replace(/\s+/g, "");
}

/**
 * Only interactive nodes, and the labelled ancestors that give them context
 * (a `form "Sign up"`, a `navigation "Main"`). Other ancestors give way to
 * their kept descendants, and text goes.
 */
export function keepInteractive<E>(children: readonly OutlineChild<E>[]): OutlineChild<E>[] {
  const kept: OutlineChild<E>[] = [];
  for (const child of children) {
    if (typeof child === "string") continue;
    const inner = keepInteractive(child.children);
    // An iframe's content is not known here, and may well be interactive.
    if (child.interactive || child.frame || (child.name !== "" && inner.length > 0)) kept.push({ ...child, children: inner });
    else kept.push(...inner);
  }
  return kept;
}

/** The outline down to `depth` levels: the top level is 1. */
export function limitDepth<E>(children: readonly OutlineChild<E>[], depth: number): OutlineChild<E>[] {
  if (depth <= 0) return [];
  return children.map((child) =>
    typeof child === "string" ? child : { ...child, children: limitDepth(child.children, depth - 1) },
  );
}

/** Where an iframe's line is in the outline's text, so the frame's Snapshot can go under it. */
export interface FrameLine {
  /** The line's index, from 0. */
  line: number;
  /** The line's indent. */
  indent: string;
  /** The line's level: the top level is 1. */
  level: number;
}

/**
 * The outline as text, one line per node. `refFor` gives an interactive
 * element its Ref, and `frameAt` is told where each iframe's line is.
 */
export function formatOutline<E>(
  children: readonly OutlineChild<E>[],
  refFor: (element: E) => string,
  frameAt?: (element: E, at: FrameLine) => void,
): string {
  const lines: string[] = [];
  const write = (items: readonly OutlineChild<E>[], indent: string) => {
    for (const item of items) {
      if (typeof item === "string") {
        lines.push(`${indent}- text: ${item.trim()}`);
        continue;
      }
      let line = `${indent}- ${item.role}`;
      if (item.frame) {
        if (item.name !== "") line += ` ${quote(item.name)}`;
        frameAt?.(item.element, { line: lines.length, indent, level: indent.length / 2 + 1 });
        lines.push(line);
        continue;
      }
      if (item.name !== "") line += ` ${quote(item.name)}`;
      for (const prop of item.props) line += ` [${prop}]`;
      if (item.interactive) line += ` [ref=${refFor(item.element)}]`;
      const [only] = item.children;
      if (item.value !== undefined) {
        line += `: ${quote(item.value)}`;
      } else if (item.children.length === 1 && typeof only === "string") {
        lines.push(`${line}: ${only.trim()}`);
        continue;
      } else if (item.children.length > 0) {
        line += ":";
      }
      lines.push(line);
      write(item.children, `${indent}  `);
    }
  };
  write(children, "");
  return lines.join("\n");
}

/** A name or value in double quotes, on one line. */
function quote(text: string): string {
  return JSON.stringify(text);
}
