/**
 * Refs for one document: `e1`, `e2`, … in order of first sight. The same
 * element keeps its Ref for as long as the document lives, and a Ref is never
 * given to another element. The registry lives in the page, so navigating to
 * a new document starts a new one.
 *
 * It holds elements weakly: a removed element can be collected, and its Ref
 * then names nothing.
 */
export class RefRegistry<E extends object = Element> {
  private readonly refs = new WeakMap<E, string>();
  private readonly elements = new Map<string, WeakRef<E>>();
  private next = 1;

  /** The element's Ref, given now if it has none yet. */
  refFor(element: E): string {
    let ref = this.refs.get(element);
    if (ref === undefined) {
      ref = `e${this.next++}`;
      this.refs.set(element, ref);
      this.elements.set(ref, new WeakRef(element));
    }
    return ref;
  }

  /** The element a Ref names, if it still exists. */
  elementFor(ref: string): E | undefined {
    return this.elements.get(ref)?.deref();
  }
}
