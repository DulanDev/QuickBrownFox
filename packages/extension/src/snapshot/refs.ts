/**
 * Refs for one document: `e1`, `e2`, … in order of first sight. The same
 * element keeps its Ref for as long as the document lives, and a Ref is never
 * given to another element. The registry lives in the page, so navigating to
 * a new document starts a new one, with a new `document` id.
 *
 * It holds elements weakly, so a removed element can be collected.
 */
export class RefRegistry<E extends object = Element> {
  /** This document's id: a Ref is only good with the id of the document that gave it. */
  readonly document = randomId();
  private readonly refs = new WeakMap<E, string>();
  private readonly elements = new Map<string, { deref(): E | undefined }>();
  private next = 1;

  /** `hold` makes the weak reference; tests replace it to stand in for collection. */
  constructor(private readonly hold: (element: E) => { deref(): E | undefined } = (element) => new WeakRef(element)) {}

  /** The element's Ref, given now if it has none yet. */
  refFor(element: E): string {
    let ref = this.refs.get(element);
    if (ref === undefined) {
      ref = `e${this.next++}`;
      this.refs.set(element, ref);
      this.elements.set(ref, this.hold(element));
    }
    return ref;
  }

  /**
   * The element a Ref was given to: "unknown" if this document never gave it
   * out, "gone" if its element has been collected.
   */
  lookup(ref: string): { element: E } | "unknown" | "gone" {
    const held = this.elements.get(ref);
    if (held === undefined) return "unknown";
    const element = held.deref();
    return element === undefined ? "gone" : { element };
  }
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Frame numbers for one page: `f1`, `f2`, … in order of first sight, by frame
 * id. The top frame keeps them, so a frame keeps its number while the top
 * document lives, even when the frame itself loads another page.
 */
export class FrameNumbers {
  private readonly numbers = new Map<number, string>();
  private readonly frames = new Map<string, number>();

  /** The frame's number, given now if it has none yet. */
  numberFor(frameId: number): string {
    let number = this.numbers.get(frameId);
    if (number === undefined) {
      number = `f${this.numbers.size + 1}`;
      this.numbers.set(frameId, number);
      this.frames.set(number, frameId);
    }
    return number;
  }

  /** The frame id a number was given to, if any. */
  frameId(number: string): number | undefined {
    return this.frames.get(number);
  }
}
