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
  element: E;
  children: OutlineChild<E>[];
}

/** A node, or a run of text. */
export type OutlineChild<E = Element> = OutlineNode<E> | string;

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
    if (child.interactive || (child.name !== "" && inner.length > 0)) kept.push({ ...child, children: inner });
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

/** The outline as text, one line per node. `refFor` gives an interactive element its Ref. */
export function formatOutline<E>(children: readonly OutlineChild<E>[], refFor: (element: E) => string): string {
  const lines: string[] = [];
  const write = (items: readonly OutlineChild<E>[], indent: string) => {
    for (const item of items) {
      if (typeof item === "string") {
        lines.push(`${indent}- text: ${item.trim()}`);
        continue;
      }
      let line = `${indent}- ${item.role}`;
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
