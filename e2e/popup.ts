/**
 * Operates the QuickBrownFox popup the way a user does: click the toolbar
 * button, read what the popup shows, click into a field and type, click a
 * button. Input is real (trusted) mouse and key events at the element's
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

export interface Popup {
  /** The text the popup shows, as a user sees it. */
  text(): Promise<string>;
  waitForText(pattern: RegExp, timeoutMs?: number): Promise<string>;
  /** Click the field labelled `label` and type `value` over what it holds. */
  fill(label: string, value: string): Promise<void>;
  /** Click the visible button named `name`: its text, or its accessible label. */
  click(name: string): Promise<void>;
}

// Prelude for scripts that work in the open popup.
const IN_POPUP = `
  const popupBrowser = document.querySelector("browser.webextension-popup-browser");
  if (!popupBrowser?.contentDocument || popupBrowser.closest("panel")?.state !== "open") {
    throw new Error("the QuickBrownFox popup is not open");
  }
  const win = popupBrowser.contentWindow;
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

  const text = () => marionette.script<string>(`${IN_POPUP} return doc.body.innerText;`);
  return {
    text,
    async waitForText(pattern, waitMs = 10_000) {
      let last = "";
      await waitFor(
        async () => pattern.test((last = await text())),
        waitMs,
        () => `popup text to match ${pattern}; it shows:\n${last}`,
      );
      return last;
    },
    async fill(label, value) {
      await marionette.script(
        `${IN_POPUP}
         const labelElement = [...doc.querySelectorAll("label")].find((l) => l.textContent.trim() === arguments[0]);
         const field = labelElement?.control;
         if (!field) throw new Error("no field labelled " + arguments[0]);
         clickAt(field);
         field.select();
         const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
         if (!tip.beginInputTransactionForTests(win)) throw new Error("cannot type into the popup");
         for (const key of arguments[1]) {
           const event = new win.KeyboardEvent("", { key });
           tip.keydown(event); tip.keyup(event);
         }
`,
        label,
        value,
      );
    },
    async click(name) {
      await marionette.script(
        `${IN_POPUP}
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
