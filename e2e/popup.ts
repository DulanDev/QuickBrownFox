/**
 * Operates the QuickBrownFox popup, and its welcome page in a tab, the way a
 * user does: click the toolbar button, read what the popup shows, click into a
 * field and type, click a button. Input is real (trusted) mouse and key events at the element's
 * position, so a hidden or covered control cannot be used.
 *
 * Firefox's remote protocols cannot see extension pages (bug 1755014), so the
 * harness works from the browser's chrome window through Marionette. That
 * needs system access (MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1) and extensions in
 * the parent process (extensions.webextensions.remote = false), which the
 * harness sets when it launches Firefox. The shipped extension has no test
 * channel of any kind.
 */
import { readFileSync } from "node:fs";
import type { Marionette } from "./marionette.ts";

export const ADDON_ID: string = JSON.parse(
  readFileSync(new URL("../packages/extension/src/manifest.json", import.meta.url), "utf8"),
).browser_specific_settings.gecko.id;

/**
 * The toolbar widget id Firefox makes for the extension's button: the add-on
 * id, lowercased, with every character outside [a-z0-9_-] replaced by "_".
 */
export const WIDGET_ID = `${ADDON_ID.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}-browser-action`;

/** A page of the extension that the user has in front of them. */
export interface ExtensionPage {
  /** The text the page shows, as a user sees it. */
  text(): Promise<string>;
  waitForText(pattern: RegExp, timeoutMs?: number): Promise<string>;
  /** Click the field labelled `label` and type `value` over what it holds. */
  fill(label: string, value: string): Promise<void>;
  /** Click the visible button named `name`: its text, or its accessible label. */
  click(name: string): Promise<void>;
}

export type Popup = ExtensionPage;

export interface WelcomePage extends ExtensionPage {
  /** Press a key, named as in `KeyboardEvent.key`, where the focus is. Returns the name of what has the focus then. */
  press(key: string): Promise<string>;
  /** Send the background page a message from this page, as a script in it could. Returns the answer, null if there is none. */
  send(message: object): Promise<unknown>;
}

// Each finds one page's `pageBrowser`, for IN_PAGE.
const POPUP = `
  const pageBrowser = document.querySelector("browser.webextension-popup-browser");
  if (!pageBrowser?.contentDocument || pageBrowser.closest("panel")?.state !== "open") {
    throw new Error("the QuickBrownFox popup is not open");
  }
`;
const WELCOME_TAB = `
  const pageBrowser = Services.wm.getMostRecentWindow("navigator:browser").gBrowser.selectedBrowser;
  if (!/^moz-extension:.*\\/welcome\\.html$/.test(pageBrowser.currentURI.spec) || pageBrowser.contentDocument?.readyState !== "complete") {
    throw new Error("the welcome page is not in front");
  }
`;

// Prelude for scripts that work in the page found.
const IN_PAGE = `
  const win = pageBrowser.contentWindow;
  const doc = win.document;
  const clickAt = (element) => {
    element.scrollIntoView({ block: "center" });
    const r = element.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = doc.elementFromPoint(x, y);
    if (!element.checkVisibility() || !(hit === element || element.contains(hit) || hit?.control === element)) {
      throw new Error("cannot click " + element.outerHTML.slice(0, 80) + ": it is hidden or covered");
    }
    const flags = { isDOMEventSynthesized: true, isWidgetEventSynthesized: false, isAsyncEnabled: false };
    win.synthesizeMouseEvent("mousedown", x, y, { button: 0, buttons: 1, clickCount: 1, modifiers: 0 }, flags);
    win.synthesizeMouseEvent("mouseup", x, y, { button: 0, buttons: 0, clickCount: 1, modifiers: 0 }, flags);
  };
  const pressKeys = (keys) => {
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    if (!tip.beginInputTransactionForTests(win)) throw new Error("cannot type into the page");
    for (const key of keys) {
      const event = new win.KeyboardEvent("", { key });
      tip.keydown(event); tip.keyup(event);
    }
  };
`;

/** Click the QuickBrownFox toolbar button and return the popup it opens. */
export async function openPopup(marionette: Marionette, timeoutMs = 10_000): Promise<Popup> {
  // Start from a closed popup, as a user who clicks the button would.
  await marionette.script(`document.querySelector("browser.webextension-popup-browser")?.closest("panel")?.hidePopup();`);
  await waitFor(
    () => marionette.script<boolean>(`return !document.querySelector("browser.webextension-popup-browser");`),
    timeoutMs,
    "the old popup to close",
  );

  const button = await marionette.script<Record<string, string>>(
    `const node = CustomizableUI.getWidget(arguments[0])?.forWindow(window)?.node;
     if (!node) throw new Error("the QuickBrownFox button is not in the toolbar");
     return node.querySelector("toolbarbutton") ?? node;`,
    WIDGET_ID,
  );
  await marionette.send("WebDriver:ElementClick", { id: Object.values(button)[0] });
  await waitFor(
    () =>
      marionette.script<boolean>(
        `const b = document.querySelector("browser.webextension-popup-browser");
         // A panel that is still "showing" drops input, as it would a user's.
         return !!b && b.closest("panel")?.state === "open" && b.currentURI.spec.endsWith("/popup.html") &&
           b.contentDocument?.readyState === "complete";`,
      ),
    timeoutMs,
    "the popup to open",
  );

  return extensionPage(marionette, POPUP);
}

/** Wait for the welcome page to load in the tab in front, and return it. */
export async function welcomePage(marionette: Marionette, timeoutMs = 10_000): Promise<WelcomePage> {
  await waitFor(
    () => marionette.script<boolean>(`${WELCOME_TAB} return true;`).catch(() => false),
    timeoutMs,
    "the welcome page to open in front",
  );
  return {
    ...extensionPage(marionette, WELCOME_TAB),
    press: (key) =>
      marionette.script<string>(
        `${WELCOME_TAB}${IN_PAGE}
         pressKeys([arguments[0]]);
         return doc.activeElement.getAttribute("aria-label") ?? doc.activeElement.textContent.trim();`,
        key,
      ),
    async send(message) {
      const { value } = await marionette.send<{ value: { answer?: unknown; error?: string } }>("WebDriver:ExecuteAsyncScript", {
        script: `const done = arguments[arguments.length - 1];
          ${WELCOME_TAB}${IN_PAGE}
          const { browser } = win.wrappedJSObject;
          browser.runtime.sendMessage(Cu.cloneInto(JSON.parse(arguments[0]), win))
            .then((answer) => done({ answer: answer === undefined ? null : JSON.parse(JSON.stringify(answer)) }))
            .catch((error) => done({ error: String(error) }));`,
        args: [JSON.stringify(message)],
      });
      if (value.error !== undefined) throw new Error(value.error);
      return value.answer;
    },
  };
}

/** How a user reads and works one of the extension's pages. `find` is the script that finds it. */
function extensionPage(marionette: Marionette, find: string): ExtensionPage {
  const prelude = find + IN_PAGE;
  const text = () => marionette.script<string>(`${prelude} return doc.body.innerText;`);
  return {
    text,
    async waitForText(pattern, waitMs = 10_000) {
      let last = "";
      await waitFor(
        async () => pattern.test((last = await text())),
        waitMs,
        () => `the page text to match ${pattern}; it shows:\n${last}`,
      );
      return last;
    },
    async fill(label, value) {
      await marionette.script(
        `${prelude}
         const labelElement = [...doc.querySelectorAll("label")].find((l) => l.textContent.trim() === arguments[0]);
         const field = labelElement?.control;
         if (!field) throw new Error("no field labelled " + arguments[0]);
         clickAt(field);
         field.select();
         pressKeys(arguments[1]);`,
        label,
        value,
      );
    },
    async click(name) {
      await marionette.script(
        `${prelude}
         const button = [...doc.querySelectorAll("button")].find(
           (b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === arguments[0] && b.checkVisibility(),
         );
         if (!button) throw new Error("no visible button named " + arguments[0]);
         clickAt(button);`,
        name,
      );
    },
  };
}

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
  what: string | (() => string),
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${typeof what === "string" ? what : what()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
