/**
 * End-to-end harness: runs QuickBrownFox the way a user does.
 *
 * - Apps connect by starting the thin forwarder over stdio, as an MCP client would.
 * - Every harness has its own temporary QuickBrownFox home and random ports,
 *   so tests never touch the user's own Daemon, the default ports or profile.
 * - Firefox runs with a temporary profile and the built extension, through web-ext.
 * - Fixture pages are served from a local HTTP server.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { DEFAULT_EXTENSION_PORTS } from "@quickbrownfox/protocol";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import webExt from "web-ext";
import { Marionette } from "./marionette.ts";
import { ADDON_ID, openPopup, welcomePage, WIDGET_ID, type Popup, type WelcomePage } from "./popup.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(root, "packages/daemon/dist/cli.js");
const EXTENSION_DIST = join(root, "packages/extension/dist");
const FIXTURES = join(root, "e2e/fixtures");
const ADD_ONS = join(root, "e2e/add-ons");

export interface BrowserReply {
  text: string;
  isError: boolean;
  /** The images the reply carries after its text, such as screenshots. Left out when it carries none. */
  images?: { data: string; mimeType: string }[];
}

export interface App {
  /** Call the `browser` tool with one or more command lines. */
  browser(commands: string): Promise<BrowserReply>;
  /** Call the `browser` tool until `done` accepts the reply, or fail after `timeoutMs`. */
  waitForBrowser(
    commands: string,
    done: (reply: BrowserReply) => boolean,
    timeoutMs?: number,
  ): Promise<BrowserReply>;
  close(): Promise<void>;
}

export interface DaemonInfo {
  port: number;
  pid: number;
  version: string;
  token: string;
  extensionPort: number;
}

/** A tab as the user sees it in the tab strip. */
export interface BrowserTab {
  url: string;
  title: string;
  /** The tab the user is looking at. */
  active: boolean;
  /** The label of the tab group it is in, if any. */
  group?: string;
  /** Set for a tab in a private window. */
  private?: true;
}

/** A running Firefox with the built extension. */
export interface Firefox {
  /** Click the QuickBrownFox toolbar button and return its popup. */
  openPopup(): Promise<Popup>;
  /** Every tab in every window, as the tab strip shows them. */
  tabs(): Promise<BrowserTab[]>;
  /** Take the tab showing `url` out of its tab group, as a user who drags it out does. */
  ungroupTab(url: string): Promise<void>;
  /** Put the tab showing `url` in the tab group labelled `label`, as a user who drags it there does. Makes the group if there is none. */
  groupTab(url: string, label: string): Promise<void>;
  /** Open `url` in a new foreground tab, as a user does, and wait for it to load. */
  openTab(url: string): Promise<void>;
  /**
   * Bring the tab showing `url` to the front, as a user who clicks it does. Marionette has
   * Firefox take its window to be in front too, whatever app really is (`focusmanager.testmode`).
   */
  showTab(url: string): Promise<void>;
  /** Let the extension run in private windows, as a user does in about:addons. Firefox reloads the extension. */
  allowInPrivateWindows(): Promise<void>;
  /**
   * Remove the extension and install it again, as a user does. Firefox then clears its storage,
   * as it does for an add-on from the store: the harness otherwise keeps it (see launchFirefox).
   * With `fromStore`, Firefox also tells the extension that the install is a lasting one.
   */
  reinstallExtension(options?: { fromStore?: boolean }): Promise<void>;
  /** Install the extension over the one there, as Firefox does with a new version from the store. */
  updateExtension(): Promise<void>;
  /** Wait for the extension's welcome page to be in the tab in front, and return it. */
  welcomePage(): Promise<WelcomePage>;
  /** The text on Firefox's clipboard. Headless, as the tests run, it is Firefox's own and not the user's. */
  copiedText(): Promise<string>;
  /**
   * Install one of our own test add-ons (a folder of `e2e/add-ons/`) next to the
   * extension, as a user who has other add-ons does.
   */
  installAddOn(name: string): Promise<void>;
  /** Open a window in front of the others, normal or private, as a user does. */
  openWindow(kind: "normal" | "private"): Promise<void>;
  /** Click the link with this text in the tab in front, with a real mouse click, as a user does. */
  clickLink(text: string): Promise<void>;
  /**
   * Allow pop-ups for the site in the tab showing `url`, in the bar Firefox shows
   * there once it blocks one, as a user does: Preferences, then Allow pop-ups.
   */
  allowPopups(url: string): Promise<void>;
  /** Firefox's downloads folder: a temporary folder of the harness's own, so tests never touch the user's. */
  downloadDir: string;
  /** Wait for a tab to show Firefox's own dialog (alert, confirm, prompt), answer it as a user does, and return its message. */
  answerDialog(accept: boolean): Promise<string>;
  /** Wait for Firefox's prompt to share data with the extension, click its Allow or Cancel button as a user does, and return its text. */
  answerDataPrompt(accept: boolean): Promise<string>;
  /** The text on the QuickBrownFox toolbar button's badge, "" when it shows none. */
  badgeText(): Promise<string>;
  exit(): Promise<void>;
}

/**
 * Installs the extension, for `marionette.scriptAsync` with its id, its folder and whether it is a lasting install.
 * Firefox installs an unsigned add-on only as a temporary one. For a lasting one, this has it leave
 * that word out of what it tells the extension: the rest is the same.
 */
const INSTALL_EXTENSION = `
  {
    const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const { FileUtils } = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
    const [id, folder, lasting] = arguments;
    const onStartup = (_event, extension) => {
      if (extension.id === id) extension.addonData.temporarilyInstalled = false;
    };
    if (lasting) ExtensionParent.apiManager.on("startup", onStartup);
    try {
      await AddonManager.installTemporaryAddon(new FileUtils.File(folder));
    } finally {
      if (lasting) ExtensionParent.apiManager.off("startup", onStartup);
    }
  }`;

export interface LaunchOptions {
  /**
   * A profile folder to use and keep, so a later launch can reuse it (to
   * restart Firefox). Without it, each launch gets a fresh profile that the
   * harness removes when it closes.
   */
  profileDir?: string;
  /** Open the tabs of the last launch again, as Firefox does for a user who set "Open previous windows and tabs". Needs `profileDir`. */
  restoreTabs?: boolean;
}

/**
 * Host names that Firefox resolves to this computer, so tests can use
 * several Sites and subdomains. They all serve the fixtures.
 */
export const TEST_HOSTS = ["qbf.test", "www.qbf.test", "a.b.qbf.test", "other.test", "notqbf.test"] as const;

export interface HarnessOptions {
  /** How many ports the Daemon and the extension have to choose from, in place of the default ones. One unless set. */
  ports?: number;
}

export interface Harness {
  home: string;
  /** The first of `extensionPorts`. */
  extensionPort: number;
  /** The ports the Daemon and the extension meet on, first choice first. */
  extensionPorts: number[];
  fixtureUrl(path?: string): string;
  /** A fixture page's URL on one of the TEST_HOSTS. */
  siteUrl(host: (typeof TEST_HOSTS)[number], path?: string): string;
  /** Start an App. `port` is the QUICKBROWNFOX_PORT in its config, when not the harness's own ports. */
  connectApp(name: string, port?: number): Promise<App>;
  launchFirefox(options?: LaunchOptions): Promise<Firefox>;
  /**
   * Raise a signal for fixture pages: the next request for `/signal/<name>`
   * answers "yes", and later ones "no" until it is raised again. A fixture
   * page polls it to act when the test says, such as a frame reloading itself.
   * A script at `/held/<name>` arrives only once the signal is raised.
   */
  signal(name: string): void;
  /** A new empty folder, removed when the harness closes. */
  tempDir(prefix: string): Promise<string>;
  daemonInfo(): Promise<DaemonInfo>;
  close(): Promise<void>;
}

export async function startHarness({ ports = 1 }: HarnessOptions = {}): Promise<Harness> {
  const home = await mkdtemp(join(tmpdir(), "qbf-home-"));
  const extensionPorts: number[] = [];
  while (extensionPorts.length < ports) {
    const port = await freePort();
    if (!extensionPorts.includes(port)) extensionPorts.push(port);
  }
  const fixtures = await serveFixtures();
  const apps: App[] = [];
  const firefoxes: Firefox[] = [];
  const tempDirs = [home];

  const env = {
    ...process.env,
    QUICKBROWNFOX_HOME: home,
    QUICKBROWNFOX_PORT: extensionPorts.join(","),
  } as Record<string, string>;

  const harness: Harness = {
    home,
    extensionPort: extensionPorts[0]!,
    extensionPorts,

    fixtureUrl: (path = "/") => new URL(path, fixtures.url).href,
    siteUrl: (host, path = "/") => new URL(path, `http://${host}:${new URL(fixtures.url).port}/`).href,
    signal: (name) => fixtures.signals.add(name),

    async connectApp(name, port) {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [CLI],
        env: port === undefined ? env : { ...env, QUICKBROWNFOX_PORT: String(port) },
        stderr: "pipe",
      });
      const client = new Client({ name, version: "1.0.0" });
      await client.connect(transport);
      const app = mcpApp(client);
      apps.push(app);
      return app;
    },

    async launchFirefox(options = {}) {
      // The built extension, with its default Daemon ports pointed at this harness.
      const sourceDir = await harness.tempDir("qbf-ext-");
      const profileDir = options.profileDir ?? (await harness.tempDir("qbf-profile-"));
      const downloadDir = await harness.tempDir("qbf-downloads-");
      await cp(EXTENSION_DIST, sourceDir, { recursive: true });
      await writeFile(join(sourceDir, "config.json"), JSON.stringify({ daemonPorts: extensionPorts }));
      const marionettePort = await freePort();
      // Lets Marionette reach the browser's chrome window, where the popup lives (see popup.ts).
      process.env.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS = "1";
      const runner = await webExt.cmd.run(
        {
          sourceDir,
          firefox: process.env.QBF_FIREFOX ?? "firefox",
          args: [...(process.env.QBF_HEADFUL ? [] : ["-headless"]), "-marionette"],
          // Always a folder the harness owns, used in place: a profile web-ext creates
          // itself is removed only on process exit, which never comes in a Vitest worker.
          firefoxProfile: profileDir,
          keepProfileChanges: true,
          pref: {
            "marionette.port": marionettePort,
            // Firefox's popup blocker, as users have it: web-ext's profile turns it off.
            "dom.disable_open_during_load": true,
            // The test Sites resolve to this computer, where the fixture server listens.
            "network.dns.localDomains": TEST_HOSTS.join(","),
            // Run extension pages in the parent process, so the chrome window can reach the popup.
            "extensions.webextensions.remote": false,
            // web-ext installs a temporary add-on, which Firefox uninstalls on exit. Keep its
            // storage, as an installed add-on keeps it, so a restarted Firefox stays paired.
            "extensions.webextensions.keepStorageOnUninstall": true,
            "extensions.webextensions.keepUuidOnUninstall": true,
            // Downloads go to the harness's own folder, never the user's Downloads.
            "browser.download.dir": downloadDir,
            "browser.download.folderList": 2,
            "browser.download.useDownloadDir": true,
            ...(options.restoreTabs ? { "browser.startup.page": 3 } : {}),
          },
          noReload: true,
          noInput: true,
        },
        { shouldExitProgram: false },
      );
      const marionette = await Marionette.connect(marionettePort);
      await marionette.send("WebDriver:NewSession", { capabilities: { pageLoadStrategy: "none" } });
      await marionette.send("Marionette:SetContext", { value: "chrome" });
      let exited = false;
      const firefox: Firefox = {
        downloadDir,
        openPopup: () => openPopup(marionette),
        ungroupTab: (url) =>
          marionette.script<void>(
            `for (const win of Services.wm.getEnumerator("navigator:browser")) {
               const tab = win.gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec === arguments[0]);
               if (tab) return win.gBrowser.ungroupTab(tab);
             }
             throw new Error("no tab shows " + arguments[0]);`,
            url,
          ),
        groupTab: (url, label) =>
          marionette.script<void>(
            `const { gBrowser } = Services.wm.getMostRecentWindow("navigator:browser");
             const tab = gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec === arguments[0]);
             if (!tab) throw new Error("no tab shows " + arguments[0]);
             const group = gBrowser.tabGroups.find((g) => g.label === arguments[1]);
             if (group) group.addTabs([tab]);
             else gBrowser.addTabGroup([tab], { label: arguments[1] });`,
            url,
            label,
          ),
        async openTab(url) {
          await marionette.script<void>(
            `const win = Services.wm.getMostRecentWindow("navigator:browser");
             win.gBrowser.selectedTab = win.gBrowser.addTab(arguments[0], {
               triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
             });`,
            url,
          );
          const deadline = Date.now() + 10_000;
          while (
            !(await marionette.script<boolean>(
              `const browser = Services.wm.getMostRecentWindow("navigator:browser").gBrowser.selectedBrowser;
               return browser.currentURI.spec === arguments[0] && !browser.webProgress.isLoadingDocument;`,
              url,
            ))
          ) {
            if (Date.now() > deadline) throw new Error(`the tab did not load ${url}`);
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        },
        async showTab(url) {
          await marionette.script<void>(
            `const win = Services.wm.getMostRecentWindow("navigator:browser");
             const tab = win.gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec === arguments[0]);
             if (!tab) throw new Error("no tab shows " + arguments[0]);
             win.gBrowser.selectedTab = tab;
             tab.linkedBrowser.focus();`,
            url,
          );
        },
        async allowPopups(url) {
          const deadline = Date.now() + 10_000;
          // Each step is tried until it works: the bar and its menu take a moment to show.
          for (const step of [
            `const tab = win.gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec === arguments[0]);
             if (!tab) return false;
             win.gBrowser.selectedTab = tab;
             const bar = win.gBrowser.getNotificationBox(tab.linkedBrowser).getNotificationWithValue("popup-blocked");
             const button = bar?.buttonContainer.querySelector(".notification-button");
             button?.click();
             return button != null;`,
            `const menu = win.document.getElementById("blockedPopupOptions");
             const item = win.document.getElementById("blockedPopupAllowSite");
             if (menu?.state !== "open" || !/^Allow pop-ups/.test(item.label)) return false;
             menu.activateItem(item);
             return true;`,
            `return Services.perms.testPermissionFromPrincipal(win.gBrowser.selectedBrowser.contentPrincipal, "popup") === Services.perms.ALLOW_ACTION;`,
          ]) {
            while (!(await marionette.script<boolean>(`const win = Services.wm.getMostRecentWindow("navigator:browser"); ${step}`, url))) {
              if (Date.now() > deadline) throw new Error(`Firefox did not offer to allow pop-ups in the tab on ${url}`);
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          }
        },
        async allowInPrivateWindows() {
          // What the "Run in Private Windows" setting of about:addons does.
          const { value: failure } = await marionette.send<{ value: string | null }>("WebDriver:ExecuteAsyncScript", {
            script: `const done = arguments[arguments.length - 1];
              (async () => {
                const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
                const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
                await ExtensionPermissions.add(arguments[0], { permissions: ["internal:privateBrowsingAllowed"], origins: [] });
                await (await AddonManager.getAddonByID(arguments[0])).reload();
              })().then(() => done(null), (error) => done(String(error)));`,
            args: [ADDON_ID],
          });
          if (failure !== null) throw new Error(`could not allow the extension in private windows: ${failure}`);
        },
        async reinstallExtension({ fromStore = false } = {}) {
          await marionette.scriptAsync(
            `const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
             const keep = ["extensions.webextensions.keepStorageOnUninstall", "extensions.webextensions.keepUuidOnUninstall"];
             for (const pref of keep) Services.prefs.setBoolPref(pref, false);
             await (await AddonManager.getAddonByID(arguments[0])).uninstall();
             ${INSTALL_EXTENSION}
             for (const pref of keep) Services.prefs.setBoolPref(pref, true);`,
            ADDON_ID,
            sourceDir,
            fromStore,
          );
        },
        updateExtension: () => marionette.scriptAsync(INSTALL_EXTENSION, ADDON_ID, sourceDir, true),
        welcomePage: () => welcomePage(marionette),
        copiedText: () =>
          marionette.script<string>(
            `const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
             transfer.init(null);
             transfer.addDataFlavor("text/plain");
             Services.clipboard.getData(transfer, Services.clipboard.kGlobalClipboard);
             const data = {};
             transfer.getTransferData("text/plain", data);
             return data.value.QueryInterface(Ci.nsISupportsString).data;`,
          ),
        async installAddOn(name) {
          const { value: failure } = await marionette.send<{ value: string | null }>("WebDriver:ExecuteAsyncScript", {
            script: `const done = arguments[arguments.length - 1];
              (async () => {
                const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
                const { FileUtils } = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
                await AddonManager.installTemporaryAddon(new FileUtils.File(arguments[0]));
              })().then(() => done(null), (error) => done(String(error)));`,
            args: [join(ADD_ONS, name)],
          });
          if (failure !== null) throw new Error(`could not install the add-on ${name}: ${failure}`);
        },
        async openWindow(kind) {
          const isPrivate = kind === "private";
          const count = await marionette.script<number>(
            `const before = [...Services.wm.getEnumerator("navigator:browser")].length;
             OpenBrowserWindow({ private: arguments[0] });
             return before;`,
            isPrivate,
          );
          const deadline = Date.now() + 10_000;
          while (
            !(await marionette.script<boolean>(
              `const win = Services.wm.getMostRecentWindow("navigator:browser");
               return [...Services.wm.getEnumerator("navigator:browser")].length > arguments[0] &&
                 PrivateBrowsingUtils.isWindowPrivate(win) === arguments[1] && !!win.gBrowserInit?.delayedStartupFinished;`,
              count,
              isPrivate,
            ))
          ) {
            if (Date.now() > deadline) throw new Error(`the ${kind} window did not open`);
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        },
        async clickLink(text) {
          // Marionette's content context reaches the pages; its element click is trusted input.
          await marionette.send("Marionette:SetContext", { value: "content" });
          try {
            const handles = await marionette.send<string[]>("WebDriver:GetWindowHandles");
            let found = false;
            for (const handle of handles) {
              await marionette.send("WebDriver:SwitchToWindow", { handle, focus: false });
              // Only the tab in front is visible.
              const { value: inFront } = await marionette.send<{ value: boolean }>("WebDriver:ExecuteScript", {
                script: `return document.visibilityState === "visible";`,
                args: [],
              });
              if (!inFront) continue;
              const { value: element } = await marionette.send<{ value: Record<string, string> }>("WebDriver:FindElement", {
                using: "link text",
                value: text,
              });
              await marionette.send("WebDriver:ElementClick", { id: Object.values(element)[0] });
              found = true;
              break;
            }
            if (!found) throw new Error("no tab is in front");
          } finally {
            await marionette.send("Marionette:SetContext", { value: "chrome" });
          }
        },
        async answerDialog(accept) {
          // Marionette's content context sees each tab's dialogs; asking for one's text leaves it open.
          await marionette.send("Marionette:SetContext", { value: "content" });
          try {
            const deadline = Date.now() + 10_000;
            for (;;) {
              for (const handle of await marionette.send<string[]>("WebDriver:GetWindowHandles")) {
                await marionette.send("WebDriver:SwitchToWindow", { handle, focus: false });
                const shown = await marionette.send<{ value: string }>("WebDriver:GetAlertText").catch(() => undefined);
                if (shown === undefined) continue;
                await marionette.send(accept ? "WebDriver:AcceptAlert" : "WebDriver:DismissAlert");
                return shown.value;
              }
              if (Date.now() > deadline) throw new Error("no tab shows a dialog");
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          } finally {
            await marionette.send("Marionette:SetContext", { value: "chrome" });
          }
        },
        async answerDataPrompt(accept) {
          const deadline = Date.now() + 10_000;
          const find = (what: string) =>
            marionette.script<never>(
              `const prompt = document.getElementById("addon-webext-permissions-notification");
               if (!prompt || document.getElementById("notification-popup").state !== "open") return null;
               ${what}`,
            );
          for (;;) {
            const text = (await find(`return prompt.innerText || prompt.textContent;`)) as string | null;
            if (text !== null) {
              // Firefox ignores clicks on a prompt that has only just opened.
              await new Promise((resolve) => setTimeout(resolve, 1_000));
              // Marionette's element click can't reach into this panel, so press the button itself.
              await find(`prompt.${accept ? "button" : "secondaryButton"}.click();`);
              return text;
            }
            if (Date.now() > deadline) throw new Error("Firefox did not ask to share data");
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        },
        badgeText: () =>
          marionette.script<string>(
            `const node = CustomizableUI.getWidget(arguments[0])?.forWindow(window)?.node;
             if (!node) throw new Error("the QuickBrownFox button is not in the toolbar");
             return node.querySelector(".toolbarbutton-badge")?.textContent ?? "";`,
            WIDGET_ID,
          ),
        tabs: () =>
          marionette.script<BrowserTab[]>(
            `const tabs = [];
             for (const win of Services.wm.getEnumerator("navigator:browser")) {
               for (const tab of win.gBrowser.tabs) {
                 const group = tab.group?.label;
                 tabs.push({
                   url: tab.linkedBrowser.currentURI.spec,
                   title: tab.label,
                   active: tab.selected && win === Services.wm.getMostRecentWindow("navigator:browser"),
                   ...(group !== undefined ? { group } : {}),
                   ...(PrivateBrowsingUtils.isWindowPrivate(win) ? { private: true } : {}),
                 });
               }
             }
             return tabs;`,
          ),
        async exit() {
          if (exited) return;
          exited = true;
          if (options.restoreTabs) {
            // Firefox saves the tabs to restore as it quits. web-ext would kill it, so wait until it has quit by itself.
            const closed = new Promise<void>((resolve) => runner.registerCleanup(resolve));
            await marionette.send("Marionette:Quit", { flags: ["eAttemptQuit"] }).catch(() => {});
            await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 15_000))]);
          }
          marionette.close();
          await runner.exit();
        },
      };
      firefoxes.push(firefox);
      return firefox;
    },

    async tempDir(prefix) {
      const dir = await mkdtemp(join(tmpdir(), prefix));
      tempDirs.push(dir);
      return dir;
    },

    async daemonInfo() {
      return JSON.parse(await readFile(join(home, "daemon.json"), "utf8")) as DaemonInfo;
    },

    async close() {
      await Promise.allSettled(apps.map((a) => a.close()));
      await Promise.allSettled(firefoxes.map((f) => f.exit()));
      await fixtures.close();
      try {
        const { pid } = await harness.daemonInfo();
        process.kill(pid, "SIGTERM");
      } catch {
        // No Daemon was started, or it has already gone.
      }
      await Promise.allSettled(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
    },
  };
  return harness;
}

function mcpApp(client: Client): App {
  const browser = async (commands: string): Promise<BrowserReply> => {
    const result = await client.callTool({ name: "browser", arguments: { commands } });
    const content = result.content as { type: string; text?: string; data?: string; mimeType?: string }[];
    const reply: BrowserReply = {
      text: content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n"),
      isError: result.isError === true,
    };
    const images = content.filter((c) => c.type === "image").map((c) => ({ data: c.data ?? "", mimeType: c.mimeType ?? "" }));
    if (images.length > 0) reply.images = images;
    return reply;
  };
  return {
    browser,
    async waitForBrowser(commands, done, timeoutMs = 20_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const reply = await browser(commands);
        if (done(reply)) return reply;
        if (Date.now() > deadline) {
          throw new Error(`gave up waiting on "${commands}"; last reply: ${reply.text}`);
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    },
    close: () => client.close(),
  };
}

export interface PairOptions {
  /**
   * Leave a step without consent waiting for the user, as it does unless they turn that off.
   * Without this the harness turns it off in the popup, as a user who leaves agents alone
   * does: most tests ask for consent with a step that fails, and only then answer.
   */
  stepsWait?: boolean;
}

/** Pair the way a user does: take the code from the agent's error and type it into the popup. */
export async function pairThroughPopup(app: App, firefox: Firefox, { stepsWait = false }: PairOptions = {}): Promise<void> {
  const code = await pairingCode(app);
  const popup = await firefox.openPopup();
  // Firefox asks once: after an un-pair it still has the user's answer.
  const asks = /Firefox then asks/.test(await popup.text());
  await popup.fill("Pairing code", code);
  await popup.click("Pair");
  if (asks) await firefox.answerDataPrompt(true);
  const paired = await firefox.openPopup();
  const text = await paired.waitForText(/^Paired\. AI apps/m);
  // A Firefox paired before keeps the setting.
  if (stepsWait || !/^Don't wait$/m.test(text)) return;
  await paired.click("Don't wait");
  await paired.waitForText(/^Wait for me$/m);
}

/**
 * Let a restarted Firefox share data again, through Allow sharing in the popup.
 * Firefox uninstalls the temporary add-on web-ext installs when it exits, and the
 * user's answer goes with it; there is no pref to keep it, as there is for storage.
 */
export async function allowSharingAgain(firefox: Firefox): Promise<void> {
  const popup = await firefox.openPopup();
  await popup.waitForText(/Paired, but AI apps can't use/);
  await popup.click("Allow sharing");
  await firefox.answerDataPrompt(true);
  await (await firefox.openPopup()).waitForText(/^Paired\. AI apps/m);
}

/** Call the browser tool until it fails for want of Pairing, and return the code it gives. */
export async function pairingCode(app: App): Promise<string> {
  const reply = await app.waitForBrowser("status", (r) => /not paired/i.test(r.text));
  const code = /\b(\d{6})\b/.exec(reply.text)?.[1];
  if (!code) throw new Error(`no Pairing code in: ${reply.text}`);
  return code;
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A free port for something that starts listening later. It is below the ports
 * that Linux (from 32768) and macOS (from 49152) give to outgoing connections:
 * one of those could take the port meanwhile, and then the Daemon can't start.
 * It is never a default port, where the user's own Daemon may be.
 */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 12_000);
    if (DEFAULT_EXTENSION_PORTS.includes(port)) continue;
    const server = createNetServer();
    const free = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (!free) continue;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
};

async function serveFixtures(): Promise<{ url: string; signals: Set<string>; close(): Promise<void> }> {
  const signals = new Set<string>();
  const server: Server = createServer(async (req, res) => {
    let path = new URL(req.url ?? "/", "http://x").pathname;
    if (path.startsWith("/private/")) {
      // Any fixture, from a site that asks for no referrer to be sent.
      path = path.slice("/private".length);
      res.setHeader("referrer-policy", "no-referrer");
    }
    if (path === "/hang") {
      // A page that never arrives, such as a frame that hasn't loaded yet. Closing the server ends it.
      return;
    }
    if (path.startsWith("/signal/")) {
      const raised = signals.delete(path.slice("/signal/".length));
      res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end(raised ? "yes" : "no");
      return;
    }
    if (path.startsWith("/held/")) {
      // An empty script that arrives once the test raises the signal, so that a page using it goes on loading until then.
      const name = path.slice("/held/".length);
      while (!signals.delete(name) && !res.destroyed) await new Promise((r) => setTimeout(r, 50));
      res.writeHead(200, { "content-type": "text/javascript" });
      res.end();
      return;
    }
    if (path === "/referrer") {
      // A page that shows what its request came with: the referrer, the query, and
      // the cookie the page gave before, which only requests from its own Site may carry.
      const shown = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": "visited=yes; SameSite=Strict" });
      res.end(
        `<!doctype html><title>Referrer</title><p id="cookie">${shown(req.headers.cookie ?? "none")}</p>` +
          `<p id="referrer">${shown(req.headers.referer ?? "none")}</p>` +
          `<p id="query">${shown(decodeURIComponent(new URL(req.url ?? "/", "http://x").search))}</p>`,
      );
      return;
    }
    if (path === "/slow-image") {
      // An image that takes a second, so a page using it finishes loading late.
      await new Promise((r) => setTimeout(r, 1_000));
      res.writeHead(200, { "content-type": "image/svg+xml" });
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
      return;
    }
    if (path === "/upload-echo" && req.method === "POST") {
      // A form sent here gets back what it sent, as plain text: an upload's file names and content show.
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end(Buffer.concat(chunks));
      return;
    }
    const file = normalize(join(FIXTURES, path.endsWith("/") ? `${path}index.html` : path));
    if (!file.startsWith(FIXTURES)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    signals,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
