/**
 * Typed text (what `fill` and `type` put in a page) never shows in output,
 * errors or the audit log. Messages are written never to repeat it; `redact`
 * is the second guard, for one that does anyway. It errs towards hiding: a
 * common word typed, such as "http", also hides where it shows in a URL. A
 * text of 1 or 2 characters is not looked for: it would mangle every message.
 */

/** The shortest typed text `redact` looks for: a shorter one would mangle the words around it. */
const MIN_REDACTED_CHARS = 3;

/**
 * `text` with each typed text in it replaced by `***`: as written, as escaped
 * in JSON, and as encoded in a URL, where a form sent with GET puts it.
 */
export function redact(text: string, secrets: readonly string[]): string {
  const forms = secrets.flatMap((s) => [s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s), new URLSearchParams({ s }).toString().slice(2)]);
  // Longest first, so that no form is cut by a shorter one inside it.
  for (const form of [...new Set(forms)].filter((f) => f.length >= MIN_REDACTED_CHARS).sort((a, b) => b.length - a.length)) {
    text = text.split(form).join("***");
  }
  return text;
}
