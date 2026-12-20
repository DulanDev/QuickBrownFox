/**
 * Whether the extension and the Daemon fit together. They update separately,
 * Firefox the one and npx the other, so either may be the older half. What
 * counts is whether the extension has every method this Daemon calls: versions
 * that differ but work together are no mismatch.
 *
 * It sees methods only. An older extension ignores a parameter it doesn't know,
 * so a new one on an old method needs a check of its own.
 */
import { ExtensionMethods, type Half, type PingParams, type PingResult, type RpcPeer, type VersionCheck } from "@quickbrownfox/protocol";
import { howToUpdate } from "./advice.ts";
import { isNewer, VERSION } from "./version.ts";

/**
 * The methods of the 0.2.0 extension, the last one that doesn't say which it
 * has. Older ones have fewer. This list never changes: a newer extension
 * reports its own.
 */
const METHODS_0_2_0: readonly string[] = [
  "extension.ping",
  "tab.navigate",
  "tab.history",
  "tab.info",
  "page.text",
  "page.value",
  "page.count",
  "page.snapshot",
  "page.find",
  "page.click",
  "page.dblclick",
  "page.hover",
  "page.drag",
  "page.select",
  "page.check",
  "page.scroll",
  "page.wait",
  "page.fill",
  "page.type",
  "page.press",
  "tab.download",
  "page.upload",
  "page.screenshot",
  "tab.list",
  "tab.close",
  "tab.requests",
  "page.dialog",
  "page.eval",
  "page.console",
  "session.ended",
];

/** Ping the extension, and tell it this Daemon's version. Only for a paired link, where every message is signed. */
export function ping(extension: RpcPeer): Promise<PingResult> {
  return extension.call<PingResult>(ExtensionMethods.ping, { daemonVersion: VERSION } satisfies PingParams);
}

/** Ask the extension for its version, methods and data consent, and compare the methods with what this Daemon needs. */
export async function checkVersions(extension: RpcPeer): Promise<VersionCheck> {
  const { extensionVersion, browserVersion, methods = METHODS_0_2_0, dataConsent } = await ping(extension);
  const fits = Object.values(ExtensionMethods).every((method) => methods.includes(method));
  return {
    extensionVersion,
    browserVersion,
    dataConsent,
    ...(fits ? {} : { older: olderHalf(extensionVersion) }),
  };
}

/** The error for a step whose method the extension answered it does not have. Rejects when the extension doesn't answer. */
export async function missingMethod(extension: RpcPeer): Promise<Error> {
  const { extensionVersion } = await ping(extension);
  return new Error(`The extension can't do this step. ${describeMismatch(olderHalf(extensionVersion), extensionVersion)}`);
}

/** Which half is older, and how the user updates it. */
export function describeMismatch(older: Half, extensionVersion: string): string {
  return `${nameOlder(older, extensionVersion, VERSION)} ${howToUpdate(older, "agent")}`;
}

/** Which half is older. */
export function nameOlder(older: Half, extensionVersion: string, daemonVersion: string): string {
  return older === "extension"
    ? `The QuickBrownFox add-on in Firefox (${extensionVersion}) is older than the Daemon (${daemonVersion}).`
    : `The QuickBrownFox Daemon (${daemonVersion}) is older than the add-on in Firefox (${extensionVersion}).`;
}

/** The half to update once the two don't fit: the extension lacks something, so it is the older one unless its version says otherwise. */
function olderHalf(extensionVersion: string): Half {
  return isNewer(extensionVersion, VERSION) ? "daemon" : "extension";
}
