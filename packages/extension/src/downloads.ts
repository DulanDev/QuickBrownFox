/**
 * Downloads: catching the download a click starts, and waiting for a
 * download to finish. Firefox saves each file in its downloads folder and,
 * if a file of that name is there already, under a new name such as
 * `report(1).pdf`: a download never replaces a file.
 *
 * The pure parts make no WebExtension calls, so they can be tested on their own.
 */
import { ErrorCodes, RpcError, STOPPED_MESSAGE, type DownloadResult } from "@quickbrownfox/protocol";

type Item = browser.downloads.DownloadItem;

/** How often a wait for a download to finish looks at it again. */
const POLL_MS = 200;

/**
 * Whether a download Firefox just started could be the one a click on
 * `page` set off: not an extension's, in the same kind of window, and with
 * the page, or the page's origin, as its referrer if it has one at all.
 */
export function fromPage(item: Pick<Item, "referrer" | "incognito" | "byExtensionId">, page: { url: string; incognito: boolean }): boolean {
  if (item.byExtensionId !== undefined || item.incognito !== page.incognito) return false;
  if (!item.referrer) return true;
  try {
    return new URL(item.referrer).origin === new URL(page.url).origin;
  } catch {
    return false;
  }
}

/** Firefox's reasons a download stops, in words. */
const REASONS: Record<string, string> = {
  FILE_FAILED: "the file could not be written",
  FILE_ACCESS_DENIED: "the downloads folder could not be written to",
  FILE_NO_SPACE: "the disk is full",
  FILE_NAME_TOO_LONG: "the file name is too long",
  FILE_TOO_LARGE: "the file is too large",
  FILE_VIRUS_INFECTED: "the file was found to hold a virus",
  FILE_TRANSIENT_ERROR: "the file could not be written for now",
  FILE_BLOCKED: "Firefox blocked the file",
  FILE_SECURITY_CHECK_FAILED: "the file failed Firefox's security check",
  FILE_TOO_SHORT: "the file arrived cut short",
  NETWORK_FAILED: "the network failed",
  NETWORK_TIMEOUT: "the network timed out",
  NETWORK_DISCONNECTED: "the network is disconnected",
  NETWORK_SERVER_DOWN: "the server is down",
  NETWORK_INVALID_REQUEST: "the request was invalid",
  SERVER_FAILED: "the server failed",
  SERVER_NO_RANGE: "the server could not resume the download",
  SERVER_BAD_CONTENT: "the server has no such file",
  SERVER_UNAUTHORIZED: "the server needs the user to sign in",
  SERVER_CERT_PROBLEM: "the server's certificate is not trusted",
  SERVER_FORBIDDEN: "the server refused",
  CRASH: "Firefox crashed",
};

/** Why a download failed, for the agent. */
export function failureMessage(item: Pick<Item, "url" | "error">): string {
  const what = `the download of ${item.url}`;
  if (item.error === "USER_CANCELED" || item.error === "USER_SHUTDOWN") return `${what} was cancelled by the user (${item.error}).`;
  if (item.error === undefined) return `${what} failed.`;
  const reason = REASONS[item.error];
  return reason === undefined ? `${what} failed (${item.error}).` : `${what} failed: ${reason} (${item.error}).`;
}

/** A finished download, as the agent sees it. */
export function resultOf(item: Pick<Item, "url" | "filename" | "fileSize" | "bytesReceived" | "mime">): DownloadResult {
  return {
    url: item.url,
    path: item.filename,
    bytes: item.fileSize >= 0 ? item.fileSize : item.bytesReceived,
    ...(item.mime ? { mime: item.mime } : {}),
  };
}

/**
 * Starts watching for the downloads Firefox starts, before an action that
 * may start one. `next` gives the first that `accept` takes, waiting for it
 * up to `ms`; `stop` stops watching.
 */
export function watchNewDownloads(accept: (item: Item) => boolean): { next(ms: number): Promise<Item | undefined>; stop(): void } {
  let found: Item | undefined;
  let wake: (() => void) | undefined;
  const onCreated = (item: Item) => {
    if (found !== undefined || !accept(item)) return;
    found = item;
    wake?.();
  };
  browser.downloads.onCreated.addListener(onCreated);
  return {
    async next(ms) {
      if (found === undefined) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      return found;
    },
    stop: () => browser.downloads.onCreated.removeListener(onCreated),
  };
}

/**
 * Waits for the download `id` to finish, by `deadline` (ms since the epoch).
 * A failed download, or one the user cancelled, fails with DOWNLOAD_FAILED.
 * One still running at the deadline, or when `stopped` says the user pressed
 * Stop, is cancelled, so no half-written file is left behind.
 */
export async function untilFinished(id: number, deadline: number, stopped: () => Promise<boolean>): Promise<DownloadResult> {
  for (;;) {
    const [item] = await browser.downloads.search({ id });
    if (item === undefined) throw new RpcError(ErrorCodes.downloadFailed, "the download was removed from Firefox's list before it finished.");
    if (item.state === "complete") return resultOf(item);
    if (item.state === "interrupted") throw new RpcError(ErrorCodes.downloadFailed, failureMessage(item));
    if (await stopped()) {
      await cancel(id);
      throw new RpcError(ErrorCodes.stopped, STOPPED_MESSAGE);
    }
    if (Date.now() >= deadline) {
      await cancel(id);
      const got = item.totalBytes > 0 ? `${item.bytesReceived.toLocaleString("en-US")} of ${item.totalBytes.toLocaleString("en-US")} bytes` : `${item.bytesReceived.toLocaleString("en-US")} bytes`;
      throw new RpcError(
        ErrorCodes.timeout,
        `the download of ${item.url} had not finished in time (${got} so far), so it was cancelled. Try again with a longer --timeout.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_MS, Math.max(deadline - Date.now(), 0))));
  }
}

/** Cancels a download, which also removes its partial file; one that has just ended needs no cancelling. */
async function cancel(id: number): Promise<void> {
  try {
    await browser.downloads.cancel(id);
  } catch {
    // It finished or failed meanwhile.
  }
}

/**
 * Asks Firefox to download `url` for an agent in `tab`, with the tab's
 * cookies, into its downloads folder, and gives the download's id. Firefox
 * shows its save dialog first only if the user has it always ask where to
 * save; a dialog still open at `deadline` fails with TIMEOUT.
 */
export async function startDownload(url: string, tab: browser.tabs.Tab, deadline: number): Promise<number> {
  const started = browser.downloads.download({
    url,
    conflictAction: "uniquify",
    ...(tab.incognito ? { incognito: true } : {}),
    ...(tab.cookieStoreId?.startsWith("firefox-container-") ? { cookieStoreId: tab.cookieStoreId } : {}),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new RpcError(
            ErrorCodes.timeout,
            `Firefox is still asking the user where to save ${url}. Ask the user to choose, or cancel, in Firefox's save dialog.`,
          ),
        ),
      Math.max(deadline - Date.now(), 0),
    );
  });
  try {
    return await Promise.race([started, late]);
  } catch (error) {
    if (error instanceof RpcError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    // The user chose Cancel in Firefox's save dialog.
    if (/cancel/i.test(message)) throw new RpcError(ErrorCodes.downloadFailed, `the download of ${url} was cancelled by the user.`);
    throw new RpcError(ErrorCodes.downloadFailed, `Firefox could not download ${url}: ${message}`);
  } finally {
    clearTimeout(timer);
  }
}
