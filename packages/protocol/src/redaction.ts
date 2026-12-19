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

/** What a redacted value reads, in a URL or a header. */
export const REDACTED = "[redacted]";

/**
 * The URL parameters whose values are secrets (a sign-in's token or code, and
 * the signature of a signed URL), in any case. Whole names only, and only
 * these: each name added breaks links that use it for something else.
 */
const SECRET_URL_PARAMS = ["access_token", "code", "sig", "signature", "x-amz-signature", "x-goog-signature"];

/**
 * A secret parameter of the query or the fragment, up to the next one or the
 * end of the URL. In a URL that another parameter holds, it is found only if
 * that URL is written as it is, not percent-encoded.
 */
const SECRET_IN_URL = new RegExp(`([?&#](?:${SECRET_URL_PARAMS.join("|")})=)[^&#\\s]+`, "gi");

/**
 * A URL, or text with URLs in it, as an agent may see it: the value of each
 * secret parameter reads `[redacted]`. This is the rule for `get links`, kept
 * here so that other commands that show a page's URLs can share it.
 */
export function redactUrl(url: string): string {
  return url.replace(SECRET_IN_URL, `$1${REDACTED}`);
}
