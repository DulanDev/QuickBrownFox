/**
 * How a locator's name or text matches an element's: a case-insensitive part
 * of it by default, or the whole of it, case included, when exact. White space
 * is squeezed on both sides first, as the Snapshot squeezes it.
 */
export function textMatches(actual: string, wanted: string, exact = false): boolean {
  const have = squeeze(actual);
  if (exact) return have === squeeze(wanted);
  return have.toLowerCase().includes(squeeze(wanted).toLowerCase());
}

function squeeze(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
