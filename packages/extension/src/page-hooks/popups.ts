/**
 * The popup hook: says which new tab or window the page asked for, when
 * Firefox's popup blocker stops one. An agent's actions are synthetic events,
 * which give the page no user activation, so the blocker stops what a user's
 * click would open: a link or form with a target, and `window.open`.
 *
 * Firefox tells the document with a trusted `DOMPopupBlocked` event, but hides
 * the URL. So the hook notes each link click, form submission and
 * `window.open` call as it happens, and matches the event to it. The page's
 * `window.open` still does what it did: the background decides whether to open the URL itself.
 */
import type { HookFrame } from "./frame.ts";

/** The hook's name, for its events. */
export const POPUP_HOOK = "popup";

/** What the frame tells the background about a new tab or window that was blocked. */
export interface PopupEvent {
  /** The URL it was for, if the hook could tell. */
  url?: string;
  /** The name of the window it was for: "_blank" or "" for a new one each time. */
  name: string;
  /**
   * A tab opened in its place does the job: the page waits for no window back,
   * as `window.open` without `noopener` does, the link does not say that its
   * page needs its opener, and no form data is sent in a body.
   */
  replaceable: boolean;
  /** The referrer policy its element or the page's markup sets, if any: the page's own header may set another. */
  referrerPolicy?: string;
}

/** Something the page did that opens a URL in the window its target names. */
interface Ask extends PopupEvent {
  /** The page called it off since: it cancelled the event. */
  cancelled(): boolean;
}

/** How long a link click or form submission waits to be matched: Firefox asks for its window right after it. */
const ASK_MS = 500;

export function hookPopups(frame: HookFrame): void {
  const { page } = frame;
  const asks = new Set<Ask>();
  /** The URL of the `window.open` call that is running, if one is: it is blocked, if at all, before it returns. */
  let opening: { url?: string } | undefined;
  let submitted: SubmitEvent | undefined;

  const note = (ask: Ask) => {
    asks.add(ask);
    setTimeout(() => asks.delete(ask), ASK_MS);
  };
  const onWindow = <E extends Event>(type: string, listener: (event: E) => void) =>
    window.addEventListener(
      type,
      (event) => {
        if (frame.role() !== "user") listener(event as E);
      },
      true,
    );

  onWindow("click", (event) => {
    const link = linkOf(event);
    // A link with `download` saves its file, and opens nothing.
    if (link === undefined || link.hasAttribute("download")) return;
    const url = resolve(link.getAttribute("href") ?? link.getAttributeNS(XLINK, "href") ?? "");
    const rel = relOf(link);
    note({
      ...(url !== undefined ? { url } : {}),
      name: link.getAttribute("target") ?? baseTarget(),
      replaceable: !rel.needsOpener,
      ...referrerPolicy(rel.noreferrer ? "no-referrer" : link.getAttribute("referrerpolicy")),
      cancelled: () => event.defaultPrevented,
    });
  });

  onWindow<SubmitEvent>("submit", (event) => void (submitted = event));
  // Fired as the form is sent, once no handler has cancelled that: `formData` is what it sends.
  onWindow<FormDataEvent>("formdata", (event) => {
    const form = event.target as HTMLFormElement;
    const submitter = submitted?.target === form && !submitted.defaultPrevented ? submitted.submitter : null;
    const attribute = (name: string) => submitter?.getAttribute(`form${name}`) ?? form.getAttribute(name);
    const action = resolve(attribute("action") || document.URL);
    const rel = relOf(form);
    const posts = (attribute("method") ?? "get").toLowerCase() === "post";
    const { formData } = event;
    note({
      // Read only once blocked: the page's own `formdata` handlers may still add to it.
      get url() {
        return action === undefined || posts ? action : withQuery(action, formData);
      },
      name: attribute("target") ?? baseTarget(),
      replaceable: !posts && !rel.needsOpener,
      ...referrerPolicy(rel.noreferrer ? "no-referrer" : null),
      cancelled: () => false,
    });
  });

  const native = page.open as ((...args: unknown[]) => unknown) | undefined;
  if (typeof native === "function") {
    frame.replace(page, "open", (...args: unknown[]) => {
      const outer = opening;
      const url = args[0] === undefined || String(args[0]) === "" ? undefined : resolve(String(args[0]));
      opening = url === undefined ? {} : { url };
      try {
        // Passed one by one: the page's function can't read an array made here.
        return native.call(page, ...args);
      } finally {
        opening = outer;
      }
    });
  }

  document.addEventListener(
    "DOMPopupBlocked",
    (event) => {
      // Only Firefox's own: a page can make one up.
      if (!event.isTrusted) return;
      const { popupWindowName, popupWindowFeatures } = event as Event & { popupWindowName: string | null; popupWindowFeatures: string | null };
      const name = popupWindowName ?? "";
      if (opening !== undefined) {
        const features = windowFeatures(popupWindowFeatures ?? "");
        const alone = features.has("noopener") || features.has("noreferrer");
        // With `noopener` the page gets null even from a window that opens.
        const policy = referrerPolicy(features.has("noreferrer") ? "no-referrer" : null);
        frame.report(POPUP_HOOK, { ...opening, name, replaceable: alone && opening.url !== undefined, ...policy } satisfies PopupEvent);
        return;
      }
      // A link's window is asked for a moment after its click, in the order of the clicks.
      const ask = [...asks].find((a) => !a.cancelled() && a.name.toLowerCase() === name.toLowerCase());
      if (ask !== undefined) asks.delete(ask);
      const url = ask?.url;
      frame.report(POPUP_HOOK, {
        ...(url !== undefined ? { url } : {}),
        name,
        replaceable: ask?.replaceable === true && url !== undefined,
        ...(ask?.referrerPolicy !== undefined ? { referrerPolicy: ask.referrerPolicy } : {}),
      } satisfies PopupEvent);
    },
    true,
  );
}

const XLINK = "http://www.w3.org/1999/xlink";

/** The link a click is on, across shadow roots, closed ones too. */
function linkOf(event: Event): Element | undefined {
  // Firefox's own `originalTarget` is the innermost element, which `target` hides in a shadow root.
  const start = (event as Event & { originalTarget?: EventTarget | null }).originalTarget ?? event.target;
  for (let node = start instanceof Node ? start : null; node !== null; node = node instanceof ShadowRoot ? node.host : node.parentNode) {
    if (node instanceof Element && node.matches("a[href], area[href], a[*|href]")) return node;
  }
  return undefined;
}

/** What a link's or form's `rel` says of the page it opens: whether it gets a referrer, and whether it needs its opener. */
function relOf(element: Element): { noreferrer: boolean; needsOpener: boolean } {
  const rel = new Set((element.getAttribute("rel") ?? "").toLowerCase().split(/\s+/));
  const noreferrer = rel.has("noreferrer");
  return { noreferrer, needsOpener: rel.has("opener") && !noreferrer && !rel.has("noopener") };
}

/** The target of links and forms that name none: the page's `<base target>`, if it has one. */
function baseTarget(): string {
  return document.querySelector("base[target]")?.getAttribute("target") ?? "";
}

/** The URL against the page's base, as a link there resolves; undefined if it is none. */
function resolve(url: string): string | undefined {
  try {
    return new URL(url, document.baseURI).href;
  } catch {
    return undefined;
  }
}

/** The URL a GET form loads: its action, with the form's data as its query. */
function withQuery(action: string, data: FormData): string {
  const query = new URLSearchParams();
  const lines = (text: string) => text.replace(/\r\n?|\n/g, "\r\n");
  // Not `entries()`: what it gives is the page's own array, which can't be read here.
  data.forEach((value, name) => query.append(lines(name), lines(typeof value === "string" ? value : value.name)));
  const url = new URL(action);
  url.search = query.toString();
  return url.href;
}

/** The referrer policy of an element that sets `own`, or else the one the page's markup sets. */
function referrerPolicy(own: string | null | undefined): { referrerPolicy?: string } {
  const policy = own || [...document.querySelectorAll("meta[name=referrer i]")].at(-1)?.getAttribute("content");
  return policy ? { referrerPolicy: policy } : {};
}

/** The names of the `window.open` features that are on, such as `noopener`. */
function windowFeatures(features: string): Set<string> {
  const on = new Set<string>();
  for (const [, name, value] of features.matchAll(/([^\s,=]+)(?:\s*=\s*([^\s,=]*))?/g)) {
    if (value === undefined || value === "" || /^(yes|true)$/i.test(value) || Number.parseInt(value, 10) > 0) on.add(name!.toLowerCase());
  }
  return on;
}
