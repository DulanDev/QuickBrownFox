/**
 * The page engine's entry in the page. The background page injects this file
 * into a tab's frames, then calls `qbfPage` in each. The extension's content
 * scripts share one scope per document, so the Ref registry made here lasts
 * as long as the document, and a new document starts a new one. Each frame
 * has its own engine and registry; the top frame's also numbers the frames.
 *
 * Answers are plain objects, so they cross back to the background page as
 * they are; the background page turns a failure into an RPC error.
 */
import { describeTarget, type LocatorTarget, type ScrollDirection, type ScrollResult, type Target } from "@quickbrownfox/protocol";
import type { FrameSlot, FrameSnapshot } from "../frames.ts";
import type { Region } from "../screenshot.ts";
import { isVisible, perform, pressFocused, scrollIntoView, scrollPage, scrollWithin, type ActionFailure, type ActionSpec, type ScrollFailure } from "./actions.ts";
import { drag } from "./drag.ts";
import { evaluateInPage, type EvalAnswer } from "./evaluate.ts";
import { leaveFocus } from "./focus.ts";
import { findMatches, formatElementMatch, formatMatch, narrowTo, nodeElements, normalizeQuery } from "./find.ts";
import { readLinks, type PageLinks } from "./links.ts";
import { locate, textOf } from "./locate.ts";
import { elementMarkdown, pageMarkdown, type PageMarkdown } from "./markdown-walk.ts";
import { compactOutline, formatOutline, keepInteractive, limitDepth, type OutlineChild } from "./outline.ts";
import { renderedOrder, renderedText } from "./rendered.ts";
import { FrameNumbers, RefRegistry } from "./refs.ts";
import { secretField } from "./secret.ts";
import { readValue, type FieldValue } from "./value.ts";
import { nodeOf, walkDocument, walkScope } from "./walk.ts";

export interface SnapshotOptions {
  /** Only interactive elements and their labelled ancestors. */
  interactive: boolean;
  /** How many levels to show, if limited. */
  depth?: number;
  /** Put before each Ref: the frame's number, such as `f1`, or nothing in the top frame. */
  prefix?: string;
}

/** A locator's matches in one frame. */
export interface FrameMatches {
  count: number;
  /** The first MAX_MATCHES_LISTED, as outline lines with Refs. */
  matches: string[];
  /** The frame's document, which gave out those Refs. */
  document: string;
}

/** How many matches a several-matches failure lists. */
export const MAX_MATCHES_LISTED = 10;

/** Why a target names no one element. `target` is the target as the agent wrote it. */
export type TargetFailure =
  | { failed: "gone" | "unknown" | "no-match" | "bad-selector"; target: string }
  /** `matches` are outline lines with Refs from `document`; `count` is how many matched in all. */
  | {
      failed: "several";
      target: string;
      count: number;
      matches: string[];
      document: string;
      /** Each frame whose matches are listed, by its prefix: its document. */
      frames?: Record<string, string>;
    };

/** An action on the element a target names, as the page engine's `act` takes it. */
export type PageAction = ActionSpec & { target: Target };

export type PageAnswer<T> =
  | { ok: T }
  | TargetFailure
  /** The element can't take the action: hidden, disabled, covered by what `by` describes, or the wrong kind. */
  | ((ActionFailure | ScrollFailure) & { target: string; end?: "source" | "target"; late?: true })
  | { failed: "no-value"; target: string }
  /** `what` says what the secret field is, such as "a card number field". */
  | { failed: "secret"; target: string; what: string };

export interface FindOptions {
  /** The text to look for. */
  query: string;
  /** How many matches to write out: the rest are only counted, and get no Ref. */
  max: number;
  /** Put before each Ref: the frame's number, such as `f1`, or nothing in the top frame. */
  prefix?: string;
}

export interface PageEngine {
  /** This frame's own Snapshot: each iframe is its line alone, and `slots` says where. */
  snapshot(options: SnapshotOptions): FrameSnapshot;
  /** As `snapshot`, of the target's subtree only, starting with its own line; depth counts from it. Empty if it is hidden. */
  scopedSnapshot(options: SnapshotOptions & { target: Target }): PageAnswer<FrameSnapshot>;
  /** The id of this frame's document, which gives out its Refs. */
  documentId(): string;
  /** The first `max` matches for the text, as outline lines with Refs, and how many there are in all. */
  find(options: FindOptions): { lines: string[]; total: number; document: string };
  /** The visible text of the target, or of the whole page. */
  text(target?: Target): PageAnswer<string>;
  /** The links shown in the target, or in the whole page. */
  links(target?: Target): PageAnswer<PageLinks>;
  /** The target as Markdown, or the page's main part, or else the whole page. */
  markdown(target?: Target): PageAnswer<PageMarkdown>;
  value(target: Target): PageAnswer<FieldValue>;
  /** How many elements the target matches. */
  count(target: Target): PageAnswer<number>;
  /**
   * Do the action on the one element the target names, once it passes the
   * action's checks: scrolled into view, visible, enabled and not covered.
   */
  act(action: PageAction): Promise<PageAnswer<true>>;
  /**
   * Drag the one element `target` names onto the one `to` names, once both
   * pass a click's checks. A failure about `to` says `end: "target"`.
   */
  drag(arg: { target: Target; to: Target }): PageAnswer<true>;
  /** Press the key, such as `Enter`, on the element that has focus in this frame, or on the page. */
  pressFocused(key: string): PageAnswer<true>;
  /** An action is about to move focus to another frame of the page: let this one know it loses it. */
  leaveFocus(): void;
  /**
   * Scroll the page, or inside the one element the target names, up or down
   * by `pixels` or by a page; or, with a target and no direction, scroll that
   * element into view.
   */
  scroll(arg: { target?: Target; direction?: ScrollDirection; pixels?: number }): PageAnswer<ScrollResult>;
  /** Whether the target names an element that is attached and visible. Several matches count. */
  shows(target: Target): PageAnswer<boolean>;
  /** Whether the page's visible text holds `query`, case and runs of white space ignored. */
  hasText(query: string): boolean;
  /**
   * The elements a locator matches in this frame: how many, the first few as
   * outline lines with Refs (each with `prefix`), and this frame's document.
   */
  matchAll(arg: { target: LocatorTarget; prefix: string }): { ok: FrameMatches } | { failed: "bad-selector"; target: string };
  /**
   * Where a screenshot draws, in CSS pixels from the document's top left: the
   * view, the whole page with `full`, or the one element a target names,
   * wherever it is. Nothing scrolls.
   */
  region(arg: { target?: Target; full?: boolean }): PageAnswer<Region>;
  /** In the top frame: the frames' numbers (`f1`), given now if they have none yet. */
  frameNumbers(frameIds: number[]): string[];
  /** In the top frame: the id of the frame with that number, or null if no frame has it. */
  frameId(number: string): number | null;
  /** Run a script in the page's own context, waiting up to `waitMs` for a promise it gives, and describe its result. */
  evaluate(arg: { script: string; waitMs: number; max: number }): Promise<EvalAnswer>;
}

declare global {
  var qbfPage: PageEngine | undefined;
}

if (globalThis.qbfPage === undefined) {
  const refs = new RefRegistry();
  const frames = new FrameNumbers();

  /**
   * The elements a target names. Refs belong to the Session that took the
   * Snapshot: without its document, a Ref is unknown to the Session even if
   * another Session got it. A Ref from another document is gone even if this
   * one gave out the same name, and so is one whose element left the page.
   */
  const matches = (target: Target): { elements: Element[] } | TargetFailure => {
    const written = describeTarget(target);
    if (target.kind !== "ref") {
      const elements = locate(document, target);
      return elements === "bad-selector" ? { failed: elements, target: written } : { elements };
    }
    if (target.document === undefined) return { failed: "unknown", target: written };
    if (target.document !== refs.document) return { failed: "gone", target: written };
    const found = refs.lookup(target.ref);
    if (found === "unknown" || found === "gone") return { failed: found, target: written };
    if (!found.element.isConnected) return { failed: "gone", target: written };
    return { elements: [found.element] };
  };

  /** The one element a target names: none or several is a failure. */
  const resolve = (target: Target): { element: Element } | TargetFailure => {
    const found = matches(target);
    if ("failed" in found) return found;
    const [element, ...others] = found.elements;
    const written = describeTarget(target);
    if (element === undefined) return { failed: "no-match", target: written };
    if (others.length === 0) return { element };
    const listed = found.elements.slice(0, MAX_MATCHES_LISTED).map((e) => describeMatch(e, refs));
    return { failed: "several", target: written, count: found.elements.length, matches: listed, document: refs.document };
  };

  /** An outline as this frame's Snapshot, cut to `depth`, each iframe's line a slot for its frame's own. */
  const frameSnapshot = (whole: OutlineChild[], depth: number | undefined, prefix: string): FrameSnapshot => {
    const outline = depth === undefined ? whole : limitDepth(whole, depth);
    const slots: FrameSlot[] = [];
    const text = formatOutline(
      outline,
      (element) => prefix + refs.refFor(element),
      (element, { line, indent, level }) => {
        const slot: FrameSlot = { line, indent };
        // The frame's Snapshot starts one level below its line.
        const left = depth === undefined ? undefined : depth - level;
        const frameId = frameIdOfElement(element);
        if (frameId !== undefined && (left === undefined || left > 0)) {
          slot.frameId = frameId;
          if (left !== undefined) slot.depth = left;
        }
        slots.push(slot);
      },
    );
    return { text, document: refs.document, slots };
  };

  globalThis.qbfPage = {
    evaluate: evaluateInPage,
    snapshot({ interactive, depth, prefix = "" }) {
      let outline = compactOutline(walkDocument(document));
      if (interactive) outline = keepInteractive(outline);
      return frameSnapshot(outline, depth, prefix);
    },
    scopedSnapshot({ target, interactive, depth, prefix = "" }) {
      const found = resolve(target);
      if ("failed" in found) return found;
      const scope = walkScope(found.element);
      if (scope === undefined) return { ok: { text: "", document: refs.document, slots: [] } };
      // The target's own line stays as it is, interactive or not: compaction and -i cut only what it holds.
      const root = { ...scope, children: compactOutline(scope.children) };
      const outline = interactive ? [{ ...root, children: keepInteractive(root.children) }] : [root];
      return { ok: frameSnapshot(outline, depth, prefix) };
    },
    documentId() {
      return refs.document;
    },
    frameNumbers(frameIds) {
      return frameIds.map((id) => frames.numberFor(id));
    },
    frameId(number) {
      return frames.frameId(number) ?? null;
    },
    find({ query, max, prefix = "" }) {
      const outline = walkDocument(document);
      const root = document.body ?? document.documentElement;
      const wanted = normalizeQuery(query);
      const nodes = nodeElements(outline);
      const matches = findMatches(outline, root, wanted, (container) => narrowTo(container, wanted, nodes));
      // Narrowed elements are found after the nodes beside them: put them all in page order.
      const at = (match: (typeof matches)[number]) => ("node" in match ? match.node.element : match.element);
      // Rendered order, not document order: shadow roots and slots move content.
      const order = renderedOrder(document);
      matches.sort((a, b) => order(at(a), at(b)));
      const refFor = (element: Element) => prefix + refs.refFor(element);
      const lines = matches
        .slice(0, max)
        .map((match) => ("node" in match ? formatMatch(match.node, refFor) : formatElementMatch(match.element, visibleText(match.element), refFor)));
      return { lines, total: matches.length, document: refs.document };
    },
    text(target) {
      if (target === undefined) return { ok: visibleText(document.body ?? document.documentElement) };
      const found = resolve(target);
      return "failed" in found ? found : { ok: visibleText(found.element) };
    },
    links(target) {
      if (target === undefined) return { ok: readLinks(document.body ?? document.documentElement) };
      const found = resolve(target);
      return "failed" in found ? found : { ok: readLinks(found.element) };
    },
    markdown(target) {
      if (target === undefined) return { ok: pageMarkdown(document) };
      const found = resolve(target);
      return "failed" in found ? found : { ok: elementMarkdown(found.element) };
    },
    value(target) {
      const found = resolve(target);
      if ("failed" in found) return found;
      const value = readValue(found.element);
      const written = describeTarget(target);
      if (value === "no-value") return { failed: value, target: written };
      if ("secret" in value) return { failed: "secret", target: written, what: value.secret };
      return { ok: value };
    },
    count(target) {
      const found = matches(target);
      return "failed" in found ? found : { ok: found.elements.length };
    },
    async act({ target, ...spec }) {
      const found = resolve(target);
      if ("failed" in found) return found;
      const failed = await perform(found.element, spec as ActionSpec);
      return failed === undefined ? { ok: true } : { ...failed, target: describeTarget(target) };
    },
    drag({ target, to }) {
      const source = resolve(target);
      if ("failed" in source) return source;
      const dropOn = resolve(to);
      if ("failed" in dropOn) return { ...dropOn, end: "target" };
      const failed = drag(source.element, dropOn.element);
      if (failed === undefined) return { ok: true };
      return { ...failed, target: describeTarget(failed.end === "source" ? target : to) };
    },
    scroll({ target, direction, pixels }) {
      if (target === undefined) return { ok: scrollPage(document, direction ?? "down", pixels) };
      const found = resolve(target);
      if ("failed" in found) return found;
      const scrolled = direction === undefined ? scrollIntoView(found.element) : scrollWithin(found.element, direction, pixels);
      return "failed" in scrolled ? { ...scrolled, target: describeTarget(target) } : { ok: scrolled };
    },
    shows(target) {
      const found = matches(target);
      if ("failed" in found) return found;
      return { ok: found.elements.some((element) => element.isConnected && isVisible(element)) };
    },
    hasText(query) {
      return normalizeQuery(visibleText(document.body ?? document.documentElement)).includes(normalizeQuery(query));
    },
    pressFocused(key) {
      const failed = pressFocused(document, key);
      return failed === undefined ? { ok: true } : { ...failed, target: "the focused element" };
    },
    leaveFocus() {
      leaveFocus(document);
    },
    region({ target, full }) {
      if (target === undefined) return { ok: full === true ? pageRegion(document) : viewRegion(document) };
      const found = resolve(target);
      if ("failed" in found) return found;
      const box = found.element.getBoundingClientRect();
      const view = document.defaultView!;
      // Only the part of the element on the page: a part beyond its edges has nothing to draw.
      const page = pageRegion(document);
      const left = Math.max(0, box.left + view.scrollX);
      const top = Math.max(0, box.top + view.scrollY);
      const width = Math.min(page.width, box.right + view.scrollX) - left;
      const height = Math.min(page.height, box.bottom + view.scrollY) - top;
      if (!isVisible(found.element) || width < 1 || height < 1) return { failed: "hidden", target: describeTarget(target) };
      return { ok: { x: left, y: top, width, height } };
    },
    matchAll({ target, prefix }) {
      const found = locate(document, target);
      if (found === "bad-selector") return { failed: found, target: describeTarget(target) };
      const listed = found.slice(0, MAX_MATCHES_LISTED).map((e) => describeMatch(e, refs, prefix));
      return { ok: { count: found.length, matches: listed, document: refs.document } };
    },
  };
}

/** The part of the page in view, less any scroll bars. */
function viewRegion(doc: Document): Region {
  const view = doc.defaultView!;
  const root = doc.documentElement;
  return { x: view.scrollX, y: view.scrollY, width: root.clientWidth || view.innerWidth, height: root.clientHeight || view.innerHeight };
}

/** The whole page, as far as it scrolls. */
function pageRegion(doc: Document): Region {
  const root = doc.documentElement;
  const body = doc.body;
  return {
    x: 0,
    y: 0,
    width: Math.max(root.scrollWidth, root.clientWidth, body?.scrollWidth ?? 0),
    height: Math.max(root.scrollHeight, root.clientHeight, body?.scrollHeight ?? 0),
  };
}

/** The id of the frame an iframe element holds, if it holds one. */
function frameIdOfElement(element: Element): number | undefined {
  try {
    const id = browser.runtime.getFrameId(element);
    return Number.isInteger(id) && id > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

/** The longest text a match shows when it has no name. */
const MATCH_TEXT_CHARS = 80;

/**
 * One match as an outline line with its Ref, such as `- button "Go" [ref=e3]`.
 * A match with no name shows the start of its text instead. In a frame, the
 * Ref starts with the frame's `prefix`.
 */
function describeMatch(element: Element, refs: RefRegistry, prefix = ""): string {
  const node = nodeOf(element);
  // A secret field's text is its value: never shown.
  if (node.name === "" && node.value === undefined && secretField(element) === undefined) {
    const text = textOf(element).replace(/\s+/g, " ").trim();
    if (text !== "") node.children = [text.length > MATCH_TEXT_CHARS ? `${text.slice(0, MATCH_TEXT_CHARS - 1)}…` : text];
  }
  return formatOutline([node], (e) => prefix + refs.refFor(e));
}

function visibleText(element: Element | null): string {
  if (element === null) return "";
  return renderedText(element);
}
