/**
 * The audit log: the extension's record of every call an agent made, with
 * when, which App and Session, what command, which Site, and the result.
 *
 * An entry names the command from a fixed set of the call's fields, never
 * from the whole params, so typed or filled text can never reach the log.
 * The pure parts (describing a call, keeping the log within its limits)
 * make no WebExtension calls, so they can be tested on their own.
 */
import { ErrorCodes, ExtensionMethods, RpcError, type RpcHandler, type SessionRef } from "@quickbrownfox/protocol";
import type { AuditEntry, AuditView } from "./audit-view.ts";
import { siteOf } from "./policy.ts";

/** The log keeps at most this many entries… */
export const MAX_ENTRIES = 10_000;
/** …and none older than this. */
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** The longest error message an entry keeps. */
export const MAX_REASON_CHARS = 300;

export type { AuditEntry } from "./audit-view.ts";

/**
 * The command a call carries out, in the `browser` tool's words. Each method
 * names only the fields it lists here; an unknown method is named by itself.
 */
export function describeCall(method: string, params: unknown): string {
  const p = (typeof params === "object" && params !== null ? params : {}) as Record<string, unknown>;
  switch (method) {
    case ExtensionMethods.navigate:
      return `goto ${typeof p.url === "string" ? p.url : "?"}`;
    case ExtensionMethods.history:
      return p.action === "back" || p.action === "forward" || p.action === "reload" ? p.action : "history";
    case ExtensionMethods.tabInfo:
      return "get url and title";
    case ExtensionMethods.text:
      return "get text";
    default:
      return method;
  }
}

/** The entry for a call that ended with `error`, or with none if it succeeded. */
export function entryFor(
  call: { time: number; session: SessionRef; method: string; params: unknown; site: string | undefined },
  error?: unknown,
): AuditEntry {
  return {
    time: call.time,
    app: call.session.app,
    session: call.session.id,
    command: describeCall(call.method, call.params),
    ...(call.site !== undefined ? { site: call.site } : {}),
    result:
      error === undefined
        ? { ok: true }
        : {
            ok: false,
            code: error instanceof RpcError ? error.code : "INTERNAL",
            reason: cap(error instanceof Error ? error.message : String(error)),
          },
  };
}

/** The entries still kept at `now`: none older than MAX_AGE_MS, and only the newest MAX_ENTRIES. */
export function trim(entries: readonly AuditEntry[], now: number): AuditEntry[] {
  const kept = entries.filter((e) => now - e.time <= MAX_AGE_MS);
  return kept.length > MAX_ENTRIES ? kept.slice(kept.length - MAX_ENTRIES) : kept;
}

function cap(text: string): string {
  return text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS - 1)}…` : text;
}

const STORAGE_KEY = "auditLog";

/** The log, kept in the extension's local storage, oldest entry first. */
export class AuditLog {
  private entries: AuditEntry[] = [];
  private readonly loaded: Promise<void>;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly onChange: () => void) {
    this.loaded = this.load();
  }

  /** `handler`, with each of its calls recorded. `siteOf` finds the Site a call is about. */
  audited(method: string, handler: RpcHandler): RpcHandler {
    return async (params: { session?: SessionRef; url?: unknown; tabId?: unknown }) => {
      const session = params?.session;
      // Every agent call carries its Session; a call without one is refused, and still logged.
      const caller = isSessionRef(session) ? session : { id: "?", app: "?" };
      const call = { time: Date.now(), session: caller, method, params, site: await siteOfCall(params) };
      try {
        if (caller !== session) throw new RpcError(ErrorCodes.refused, "refused: the call names no Session.");
        const result = await handler(params);
        this.add(entryFor(call));
        return result;
      } catch (error) {
        this.add(entryFor(call, error));
        throw error;
      }
    };
  }

  /** The newest `limit` entries, newest first, and how many the log holds. */
  async latest(limit: number): Promise<AuditView> {
    await this.loaded;
    this.entries = trim(this.entries, Date.now());
    return { entries: this.entries.slice(-limit).reverse(), total: this.entries.length };
  }

  private add(entry: AuditEntry): void {
    this.saving = this.saving.then(async () => {
      await this.loaded;
      this.entries = trim([...this.entries, entry], Date.now());
      try {
        await browser.storage.local.set({ [STORAGE_KEY]: this.entries });
      } catch (error) {
        console.warn(`QuickBrownFox could not save the audit log: ${String(error)}`);
      }
      this.onChange();
    });
  }

  private async load(): Promise<void> {
    const { [STORAGE_KEY]: stored } = await browser.storage.local.get(STORAGE_KEY);
    this.entries = Array.isArray(stored) ? trim(stored.filter(isEntry), Date.now()) : [];
  }
}

/** The Site a call is about: its URL's, or its tab's page's, as the call arrives. */
async function siteOfCall(params: { url?: unknown; tabId?: unknown } | undefined): Promise<string | undefined> {
  if (typeof params?.url === "string") return siteOf(params.url);
  if (typeof params?.tabId !== "number") return undefined;
  try {
    const tab = await browser.tabs.get(params.tabId);
    return tab.url === undefined ? undefined : siteOf(tab.url);
  } catch {
    return undefined;
  }
}

function isSessionRef(value: unknown): value is SessionRef {
  const v = value as SessionRef | undefined;
  return typeof v?.id === "string" && typeof v.app === "string";
}

function isEntry(value: unknown): value is AuditEntry {
  const v = value as AuditEntry | undefined;
  return (
    typeof v?.time === "number" &&
    typeof v.app === "string" &&
    typeof v.session === "string" &&
    typeof v.command === "string" &&
    typeof v.result?.ok === "boolean"
  );
}
