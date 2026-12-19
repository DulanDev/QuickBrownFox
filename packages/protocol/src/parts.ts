/** Reading on (`--offset`): a read too long for one answer, taken one part at a time. */

/** What a read that can start part way through takes. */
export interface PartParams {
  /** Where to start: how many characters, links or chosen options to skip. From the start if left out. */
  offset?: number;
}

/** What such a read says of the part it gives. */
export interface PartResult {
  /**
   * Where the part starts: the offset asked for, or the end if that is past
   * it, or a little less if that would split what belongs together: a surrogate
   * pair, or in Markdown code within a text or a `\` and the sign it escapes.
   * The next part starts at this plus the part's length. Left out by an extension from before `--offset` (0.2.0 and older),
   * which ignores the offset and gives the start.
   */
  offset?: number;
}

/** A valid offset: a whole number, 0 or more. */
export function isReadOffset(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
