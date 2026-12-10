/**
 * Background page: keeps the link to the Daemon open, answers its RPC calls,
 * and serves the popup. MV2's persistent background page keeps the
 * WebSocket alive.
 */
import { DEFAULT_EXTENSION_PORT, ExtensionMethods, type PingResult, type RpcHandlers } from "@quickbrownfox/protocol";
import { DaemonLink, type LinkStatus } from "./daemon-link.ts";
import { AgentTabs } from "./tabs.ts";
import type { PopupRequest } from "./popup-messages.ts";

const tabs = new AgentTabs();

const handlers: RpcHandlers = {
  [ExtensionMethods.navigate]: (params) => tabs.navigate(params),
  [ExtensionMethods.history]: (params) => tabs.history(params),
  [ExtensionMethods.tabInfo]: (params) => tabs.tabInfo(params),
  [ExtensionMethods.ping]: async (): Promise<PingResult> => ({
    extensionVersion: browser.runtime.getManifest().version,
    browserVersion: (await browser.runtime.getBrowserInfo()).version,
  }),
};

/** The Daemon port: the user's choice if any, else the packaged default (8089). */
async function daemonPort(): Promise<number> {
  const { daemonPort: chosen } = await browser.storage.local.get("daemonPort");
  if (typeof chosen === "number") return chosen;
  try {
    const packaged = await (await fetch(browser.runtime.getURL("config.json"))).json();
    if (typeof packaged.daemonPort === "number") return packaged.daemonPort;
  } catch {
    // Fall through to the built-in default.
  }
  return DEFAULT_EXTENSION_PORT;
}

const link = new DaemonLink(handlers, daemonPort, (status: LinkStatus) => {
  // Tell an open popup; with none open there is nobody to tell.
  browser.runtime.sendMessage({ type: "status-changed", status }).catch(() => {});
});

const POPUP_URL = browser.runtime.getURL("popup.html");

browser.runtime.onMessage.addListener((message: PopupRequest, sender) => {
  // Only our popup may pair or un-pair: never a content script or another extension.
  if (sender.id !== browser.runtime.id || !sender.url?.startsWith(POPUP_URL)) return undefined;
  switch (message?.type) {
    case "status":
      return Promise.resolve(link.getStatus());
    case "pair":
      return link.pair(String(message.code ?? ""));
    case "unpair":
      return link.unpair().then(() => ({ ok: true }));
    default:
      return undefined;
  }
});

link.start();
