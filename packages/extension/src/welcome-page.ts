/**
 * The background page's side of the welcome page, which leads a new user from
 * installing the extension to Pairing. It opens once, and is told how far the
 * user has come. It is told that over a port, and nothing it says is listened to:
 * only the popup may pair or change consent.
 */
import type { LinkStatus } from "./daemon-link.ts";

/**
 * All the welcome page listens to. The popup's notices reach every open page of the
 * extension, this one too, but it has no use for them.
 */
export interface WelcomeState {
  connection: LinkStatus["connection"];
  paired: boolean;
  /** The user has let the extension share data with Apps. */
  dataConsent: boolean;
  /** The user pressed Stop and not Resume. */
  stopped: boolean;
}

/** The page's file. Web pages can't open or frame it: the manifest lists no web-accessible resources. */
const PAGE = "welcome.html";

export const openWelcomePage = () => browser.tabs.create({ url: browser.runtime.getURL(PAGE) });

export class WelcomePage {
  /** A port to each tab that shows the page. */
  private readonly ports = new Set<browser.runtime.Port>();

  constructor(private readonly state: () => Promise<WelcomeState>) {}

  /** Call it as the background page starts: Firefox reports an install only to a listener that is there by then. */
  start(): void {
    browser.runtime.onInstalled.addListener(({ reason, temporary }) => {
      // Not after an update of the extension or Firefox, nor for a developer's temporary add-on.
      if (reason !== "install" || temporary) return;
      void openWelcomePage().catch((error) => console.warn(`QuickBrownFox could not open its welcome page: ${String(error)}`));
    });
    browser.runtime.onConnect.addListener((port) => {
      const { id, url } = port.sender ?? {};
      if (id !== browser.runtime.id || !url?.startsWith(browser.runtime.getURL(PAGE))) return;
      this.ports.add(port);
      port.onDisconnect.addListener(() => void this.ports.delete(port));
      this.tell([port]);
    });
  }

  /** Tell every open welcome page how things stand now. */
  changed(): void {
    this.tell([...this.ports]);
  }

  private tell(ports: browser.runtime.Port[]): void {
    if (ports.length === 0) return;
    void this.state()
      .then((state) => {
        // A page may have closed meanwhile.
        for (const port of ports) if (this.ports.has(port)) port.postMessage(state);
      })
      .catch((error) => console.warn(`QuickBrownFox could not update its welcome page: ${String(error)}`));
  }
}
