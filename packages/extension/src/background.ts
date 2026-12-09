/**
 * Background page: keeps the link to the Daemon open and answers its RPC calls.
 * MV2's persistent background page keeps this WebSocket alive.
 */
import {
  DEFAULT_EXTENSION_PORT,
  ExtensionMethods,
  RpcPeer,
  type PingResult,
  type RpcHandlers,
} from "@quickbrownfox/protocol";

const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 5_000;

const handlers: RpcHandlers = {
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

/** Connect, and reconnect with backoff whenever the Daemon is down or goes away. */
function connect(retryMs = FIRST_RETRY_MS): void {
  void daemonPort().then((port) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    let opened = false;
    const peer = new RpcPeer((message) => ws.send(JSON.stringify(message)), handlers);

    ws.addEventListener("open", () => {
      opened = true;
    });
    ws.addEventListener("message", (event) => {
      try {
        peer.receive(JSON.parse(String(event.data)));
      } catch {
        // Ignore anything that is not JSON.
      }
    });
    ws.addEventListener("close", () => {
      peer.close("NOT_CONNECTED", "Daemon disconnected");
      // After a good connection, start the backoff again from the beginning.
      const delay = opened ? FIRST_RETRY_MS : retryMs;
      setTimeout(() => connect(Math.min(delay * 2, MAX_RETRY_MS)), delay);
    });
  });
}

connect();
