/**
 * Frames: putting a page's Snapshot together from its frames' Snapshots, and
 * routing a frame's Ref (`f1e3`) to its frame. Runs in the background page.
 *
 * The page engine runs in every frame, and each frame keeps its own Ref
 * registry. A frame's Snapshot shows each of its iframes as a line alone; this
 * module asks each readable child frame for its own Snapshot and puts it
 * under that line. The top frame numbers the frames (`f1`, `f2`, …) by their
 * frame ids, so a frame keeps its number while the top document lives, and
 * a frame's Refs carry its number as their prefix.
 *
 * Which frames are read is the policy's call: a frame needs its own Site's
 * Read consent, which the top page's never covers (ADR 0006). A frame the
 * policy refuses shows as its line alone, marked with why when the refusal is
 * about its Site (`[no consent for ads.example]`, `[blocked: ads.example]`).
 */
import { ErrorCodes } from "@quickbrownfox/protocol";
import type { Decision } from "./policy.ts";

/** Where an iframe's line is in its parent frame's Snapshot text, and which frame it holds. */
export interface FrameSlot {
  /** The line's index, from 0. */
  line: number;
  /** The line's indent: the frame's Snapshot goes one level deeper. */
  indent: string;
  /** The frame's id, if it has one and is within the depth asked for. */
  frameId?: number;
  /** How many levels the frame's own Snapshot may show, if limited. */
  depth?: number;
}

/** One frame's own Snapshot, as its page engine gives it. */
export interface FrameSnapshot {
  text: string;
  /** The id of the frame's document, which gave out its Refs. */
  document: string;
  /** Its iframes' lines. */
  slots: FrameSlot[];
}

export interface FrameSnapshotOptions {
  interactive: boolean;
  depth?: number;
}

/** A frame as `webNavigation.getAllFrames` gives it. */
export interface FrameFacts {
  url: string;
  parentFrameId: number;
}

/** What `snapshotFrames` needs from the tab. */
export interface FrameIO {
  /**
   * The policy's decision on reading a frame whose content belongs to
   * `frameUrl`, in the page being read. The caller may show a refusal for
   * want of consent to the user as a request.
   */
  decide(frameUrl: string): Promise<Decision>;
  /** Every frame in the tab, by frame id. */
  frames(): Promise<Map<number, FrameFacts>>;
  /**
   * The frame's own Snapshot, with `prefix` before each of its Refs, if the
   * frame still shows `url`. Undefined if it can't be read now: it moved on,
   * is gone, or didn't answer in time.
   */
  snapshot(frameId: number, url: string, options: FrameSnapshotOptions & { prefix: string }): Promise<FrameSnapshot | undefined>;
  /** The top frame's numbers (`f1`) for these frames, given now if they have none yet. */
  prefixes(frameIds: number[]): Promise<string[]>;
}

/** The most frames one Snapshot reads, so a page can't make it read without end. */
export const MAX_FRAMES = 50;

/** A Snapshot of the whole page, frames included. */
export interface PageSnapshot {
  text: string;
  /** The top frame's document. */
  document: string;
  /** Each frame whose content was shown, by its prefix: the id of its document. */
  frames: Record<string, string>;
}

/** Thrown when the top frame changed between the policy's decision and the read. */
export class PageChanged extends Error {
  constructor() {
    super("the page changed while it was being read. Try again.");
  }
}

/**
 * The page's Snapshot, with each readable frame's Snapshot under its iframe's
 * line, down through nested frames. `topUrl` is the page the policy allowed:
 * the top frame is read only while it still shows it.
 */
export async function snapshotFrames(io: FrameIO, topUrl: string, options: FrameSnapshotOptions): Promise<PageSnapshot> {
  const top = await io.snapshot(0, topUrl, { ...options, prefix: "" });
  if (top === undefined) throw new PageChanged();
  const { text, frames } = await nestFrameSnapshots(io, topUrl, top, topUrl, options);
  return { text, document: top.document, frames };
}

/**
 * One frame's Snapshot, `snapshot`, with each readable frame's Snapshot under
 * its iframe's line, down through nested frames. `siteUrl` is the URL whose
 * Site the frame's content belongs to (see `effectiveUrl`); `topUrl` is the
 * page the policy allowed. Returns the text, and each frame shown by its
 * prefix: the id of its document.
 */
export async function nestFrameSnapshots(
  io: FrameIO,
  topUrl: string,
  snapshot: FrameSnapshot,
  siteUrl: string,
  options: FrameSnapshotOptions,
): Promise<Omit<PageSnapshot, "document">> {
  const frames = await io.frames();
  const documents: Record<string, string> = {};
  let budget = MAX_FRAMES;

  /** A frame's Snapshot with its own frames' Snapshots nested in it. */
  const nest = async (snapshot: FrameSnapshot, url: string): Promise<string> => {
    const decided = await Promise.all(
      snapshot.slots.map(async (slot): Promise<FrameChild | RefusedFrame | undefined> => {
        // Past the budget, a frame is neither read nor asked about.
        if (slot.frameId === undefined || budget <= 0) return undefined;
        const frameUrl = frames.get(slot.frameId)?.url;
        const siteUrl = effectiveUrl(frames, slot.frameId, url);
        if (frameUrl === undefined || siteUrl === undefined) return undefined;
        const decision = await io.decide(siteUrl);
        if (!decision.allow) {
          const mark = frameMark(decision);
          return mark === undefined ? undefined : { mark };
        }
        return { frameId: slot.frameId, frameUrl, siteUrl, ...(slot.depth === undefined ? {} : { depth: slot.depth }) };
      }),
    );
    // The budget goes to the frames that will be read, in page order.
    const readable = decided.map((d) => {
      if (d === undefined || "mark" in d) return d;
      if (budget <= 0) return undefined;
      budget--;
      return d;
    });
    const wanted = readable.filter((r): r is FrameChild => r !== undefined && !("mark" in r));
    const prefixes = wanted.length === 0 ? [] : await io.prefixes(wanted.map((r) => r.frameId));
    const children = await Promise.all(
      readable.map(async (child) => {
        if (child === undefined || "mark" in child) return child;
        const prefix = prefixes[wanted.indexOf(child)]!;
        const depth = child.depth === undefined ? {} : { depth: child.depth };
        const own = await io.snapshot(child.frameId, child.frameUrl, { interactive: options.interactive, ...depth, prefix });
        if (own === undefined) return undefined;
        documents[prefix] = own.document;
        return nest(own, child.siteUrl);
      }),
    );
    return nestFrames(snapshot, children);
  };

  const text = await nest(snapshot, siteUrl);
  return { text, frames: documents };
}

/** A child frame the policy lets the Snapshot read. */
interface FrameChild {
  frameId: number;
  frameUrl: string;
  siteUrl: string;
  depth?: number;
}

/** A child frame the policy refused, with the mark its line ends with. */
interface RefusedFrame {
  mark: string;
}

/**
 * The mark on a refused frame's line: why it shows nothing, when the refusal
 * is about its Site. Other refusals (a frame on no Site) leave the line bare.
 */
export function frameMark(decision: Extract<Decision, { allow: false }>): string | undefined {
  if (decision.site === undefined) return undefined;
  if (decision.code === ErrorCodes.noConsent) return `[no consent for ${decision.site}]`;
  if (decision.code === ErrorCodes.blocked) return `[blocked: ${decision.site}]`;
  return undefined;
}

/**
 * A frame's Snapshot text with each child frame's text under its iframe's
 * line, one level deeper. `children` follows `snapshot.slots`; a child with
 * nothing to show, or not read, leaves its line alone, and a `mark` goes at
 * the end of its line.
 */
export function nestFrames(
  snapshot: Pick<FrameSnapshot, "text" | "slots">,
  children: readonly (string | RefusedFrame | undefined)[],
): string {
  const lines = snapshot.text.split("\n");
  // From the last slot back, so each slot's line index still holds.
  for (let i = snapshot.slots.length - 1; i >= 0; i--) {
    const child = children[i];
    if (child === undefined || child === "") continue;
    const { line, indent } = snapshot.slots[i]!;
    if (typeof child !== "string") {
      lines[line] += ` ${child.mark}`;
      continue;
    }
    lines[line] += ":";
    lines.splice(line + 1, 0, ...child.split("\n").map((l) => `${indent}  ${l}`));
  }
  return lines.join("\n");
}

/** A Ref, split into its frame (`f2`), if it is a frame's, and the Ref in that frame (`e13`). */
export function splitRef(ref: string): { frame?: string; ref: string } {
  const match = /^(f\d+)(e\d+)$/.exec(ref);
  return match ? { frame: match[1]!, ref: match[2]! } : { ref };
}

/**
 * The URLs whose Sites a frame's content is reached through: its own content's
 * (as `effectiveUrl` gives it), then each enclosing frame's, up to but not
 * including the top frame. A frame is read only when every one is allowed, as
 * the Snapshot never goes into a frame it may not read. Undefined if a frame
 * on the way is not there.
 */
export function frameChain(frames: Map<number, FrameFacts>, frameId: number): string[] | undefined {
  const urls: string[] = [];
  for (let id = frameId; id !== 0; ) {
    const frame = frames.get(id);
    const url = effectiveUrl(frames, id);
    if (frame === undefined || url === undefined || urls.length > frames.size) return undefined;
    urls.push(url);
    id = frame.parentFrameId;
  }
  return urls;
}

/**
 * The URL whose Site a frame's content belongs to: its own, or for an
 * `about:blank` or `about:srcdoc` frame, which its parent made and fills,
 * its parent's. `parentUrl` stands in for the parent's when the caller knows it.
 */
export function effectiveUrl(frames: Map<number, FrameFacts>, frameId: number, parentUrl?: string): string | undefined {
  const frame = frames.get(frameId);
  if (frame === undefined) return undefined;
  if (frame.url !== "about:blank" && frame.url !== "about:srcdoc") return frame.url;
  return parentUrl ?? effectiveUrl(frames, frame.parentFrameId);
}
