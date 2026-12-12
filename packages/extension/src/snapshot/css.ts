/**
 * CSS selectors that reach across shadow boundaries. The browser matches a
 * selector inside one tree only, but a Snapshot shows a component's content
 * as part of the page, so `form#signup input` should find an input inside a
 * component in that form. So a selector is split into compounds, each
 * compound is matched by the browser, and the combinators between them are
 * followed here, through whatever parents the caller gives: a shadow root's
 * children have its host as their parent.
 *
 * Compounds (`button.primary:not(.x)`) are never taken apart, so what is
 * inside `:is()`, `:not()` or `:has()` still matches within one tree.
 *
 * Splitting is pure, and matching works on any tree, so both are tested
 * without a page.
 */

export type Combinator = " " | ">" | "+" | "~";

/** One compound, and the combinator that joins it to the compound before it. */
export type Step = { compound: string; combinator?: Combinator };

/** A complex selector, such as `.card > button`, as steps from left to right. */
export type ComplexSelector = Step[];

/** How a tree answers the questions matching asks. */
export interface SelectorTree<E> {
  /** Whether the element matches a compound, by the browser's own rules. */
  matches(element: E, compound: string): boolean;
  /** The element's parent, the host for a shadow root's child, or null at the top. */
  parent(element: E): E | null;
  /** The element's previous sibling element, or null if it is the first. */
  previous(element: E): E | null;
}

const COMBINATORS = new Set([">", "+", "~"]);

/**
 * The selector list's complex selectors, or undefined if this simple reading
 * cannot split it (the caller then leaves the selector to the browser).
 */
export function splitSelector(selector: string): ComplexSelector[] | undefined {
  const list: ComplexSelector[] = [];
  let steps: ComplexSelector = [];
  let compound = "";
  let pending: Combinator | undefined;
  let depth = 0;
  let quote: string | undefined;

  /** End the compound being read, if there is one. */
  const endCompound = (): boolean => {
    if (compound === "") return true;
    if (steps.length === 0) {
      if (pending !== undefined && pending !== " ") return false;
      steps.push({ compound });
    } else {
      steps.push({ compound, combinator: pending ?? " " });
    }
    compound = "";
    pending = undefined;
    return true;
  };

  for (let i = 0; i < selector.length; i++) {
    const char = selector[i]!;
    if (char === "\\") {
      compound += char + (selector[i + 1] ?? "");
      i++;
      continue;
    }
    if (quote !== undefined) {
      compound += char;
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      compound += char;
      continue;
    }
    if (char === "(" || char === "[") depth++;
    if (char === ")" || char === "]") depth--;
    if (depth > 0 || char === ")" || char === "]") {
      compound += char;
      continue;
    }
    if (char === ",") {
      if (!endCompound() || steps.length === 0 || pending !== undefined) return undefined;
      list.push(steps);
      steps = [];
      continue;
    }
    if (/\s/.test(char)) {
      if (!endCompound()) return undefined;
      if (steps.length > 0 && pending === undefined) pending = " ";
      continue;
    }
    if (COMBINATORS.has(char)) {
      if (!endCompound() || steps.length === 0 || (pending !== undefined && pending !== " ")) return undefined;
      pending = char as Combinator;
      continue;
    }
    compound += char;
  }
  if (quote !== undefined || depth !== 0 || !endCompound() || steps.length === 0) return undefined;
  if (pending !== undefined && pending !== " ") return undefined;
  list.push(steps);
  return list;
}

/** Whether the element matches any of the complex selectors. */
export function matchesAcross<E>(element: E, selectors: readonly ComplexSelector[], tree: SelectorTree<E>): boolean {
  return selectors.some((steps) => matchesFrom(element, steps, steps.length - 1, tree));
}

/** Whether the element matches step `at` and the steps before it. */
function matchesFrom<E>(element: E, steps: ComplexSelector, at: number, tree: SelectorTree<E>): boolean {
  const step = steps[at]!;
  if (!tree.matches(element, step.compound)) return false;
  if (at === 0) return true;
  switch (step.combinator ?? " ") {
    case ">": {
      const parent = tree.parent(element);
      return parent !== null && matchesFrom(parent, steps, at - 1, tree);
    }
    case "+": {
      const previous = tree.previous(element);
      return previous !== null && matchesFrom(previous, steps, at - 1, tree);
    }
    case "~":
      for (let sibling = tree.previous(element); sibling !== null; sibling = tree.previous(sibling)) {
        if (matchesFrom(sibling, steps, at - 1, tree)) return true;
      }
      return false;
    default:
      for (let ancestor = tree.parent(element); ancestor !== null; ancestor = tree.parent(ancestor)) {
        if (matchesFrom(ancestor, steps, at - 1, tree)) return true;
      }
      return false;
  }
}
