/**
 * Dialogs in agent tabs: the background's side of the dialog hook (see
 * `page-hooks/dialogs.ts`). It keeps the answer `dialog` queued for each tab,
 * gives it to the tab's frames that may get it, records each dialog a frame
 * answered, and adds a step's dialogs to its result.
 */
import {
  ErrorCodes,
  ExtensionMethods,
  isTypedText,
  MAX_DIALOG_MESSAGE_CHARS,
  MAX_TYPED_CHARS,
  RpcError,
  type DialogParams,
  type DialogReport,
  type RpcHandler,
} from "@quickbrownfox/protocol";
import { DialogLog } from "./dialog-log.ts";
import type { PageHooks, HookedFrame } from "./page-hooks.ts";
import { DIALOG_HOOK, type DialogEvent } from "./page-hooks/dialogs.ts";
import type { QueuedAnswer } from "./page-hooks/dialog-answer.ts";
import { siteOf } from "./policy.ts";

/** The calls whose step reports the dialogs it set off: navigations and actions. */
const REPORTING: ReadonlySet<string> = new Set([
  ExtensionMethods.navigate,
  ExtensionMethods.history,
  ExtensionMethods.click,
  ExtensionMethods.dblclick,
  ExtensionMethods.hover,
  ExtensionMethods.select,
  ExtensionMethods.check,
  ExtensionMethods.fill,
  ExtensionMethods.type,
  ExtensionMethods.press,
]);

export class Dialogs {
  /** Each tab's queued answer, until a dialog uses it: the id of the Session that queued it, and the Site of the page the tab showed then. */
  private readonly queued = new Map<number, { answer: QueuedAnswer; session: string; site: string | undefined }>();
  private readonly log = new DialogLog();

  /** `requireInteract` fails unless the Session may act on the tab: one of its agent tabs, under Interact consent. */
  constructor(
    private readonly hooks: PageHooks,
    private readonly requireInteract: (params: DialogParams) => Promise<void>,
  ) {
    // An answer is typed text: only frames the agent may act in get it, and only while the tab is still the Session's
    // that queued it, as a later one may adopt the tab.
    hooks.provide(DIALOG_HOOK, ({ tabId, access }) => {
      const queued = this.queued.get(tabId);
      return access.interact && queued?.session === access.session ? queued.answer : undefined;
    });
    hooks.listen(DIALOG_HOOK, (frame, event) => this.record(frame, event));
    browser.tabs.onRemoved.addListener((tabId) => {
      this.queued.delete(tabId);
      this.log.forget(tabId);
    });
  }

  /** `page.dialog`: queues the answer for the next dialog in the tab, in place of one queued before. */
  async queue(params: DialogParams): Promise<void> {
    const { tabId, accept, text } = params;
    if (typeof accept !== "boolean") throw new RpcError(ErrorCodes.refused, "dialog takes accept: true or false.");
    if (text !== undefined && (!accept || !isTypedText(text))) {
      throw new RpcError(ErrorCodes.refused, `dialog takes text only to accept, at most ${MAX_TYPED_CHARS.toLocaleString("en-US")} characters.`);
    }
    await this.requireInteract(params);
    await this.hooks.activate();
    const site = await siteOfTab(tabId);
    // Asked again right before it is queued: the user may have ruled out acting there, which takes back only what is queued.
    await this.requireInteract(params);
    this.queued.set(tabId, { answer: { accept, ...(text !== undefined ? { text } : {}) }, session: params.session.id, site });
    await this.hooks.refresh(tabId);
  }

  /**
   * Takes back queued answers, from the pages too: every one, as the user
   * turned Interaction off, or those for `site`, as they blocked it, made it
   * read-only or revoked consent there. `keeps` says which Sessions, by id,
   * may still act there: their answers stay.
   * An answer is for a Site if its tab shows a page there, or did when it was
   * queued. In a tab on another Site, only the frames that show `site` lose it.
   */
  async withdrawAnswers(site?: string, keeps: (session: string) => boolean = () => false): Promise<void> {
    if (site === undefined) this.queued.clear();
    else {
      await Promise.all(
        [...this.queued].map(async ([tabId, queued]) => {
          if (keeps(queued.session)) return;
          const isForSite = queued.site === site || (await siteOfTab(tabId)) === site;
          // Not one queued meanwhile, which the policy has just allowed.
          if (isForSite && this.queued.get(tabId) === queued) this.queued.delete(tabId);
        }),
      );
    }
    await this.hooks.refresh().catch(() => {});
  }

  /**
   * Wraps a call's handler so that, for a navigation or an action, its result
   * lists the dialogs the page opened meanwhile. The hooks are registered first,
   * so that a page the call loads has them from its start.
   */
  reporting(method: string, handler: RpcHandler): RpcHandler {
    if (!REPORTING.has(method)) return handler;
    return (params) =>
      this.hooks.using(async () => {
        const mark = this.log.mark();
        const result = await handler(params);
        await this.hooks.settled();
        const tabId = (result as { tabId?: unknown }).tabId ?? (params as { tabId?: unknown }).tabId;
        const dialogs = typeof tabId === "number" ? this.log.since(tabId, mark) : [];
        return dialogs.length === 0 ? result : { ...(result as object), dialogs };
      });
  }

  private record(frame: HookedFrame, event: unknown): void {
    if (!isDialogEvent(event)) return;
    if (event.queued && this.queued.delete(frame.tabId)) void this.hooks.refresh(frame.tabId);
    const report: DialogReport = {
      kind: event.kind,
      ...(frame.access.read
        ? { message: cut(event.message, MAX_DIALOG_MESSAGE_CHARS) }
        : frame.access.site !== undefined
          ? { site: frame.access.site }
          : {}),
      answer: event.accepted ? "accepted" : "dismissed",
      queued: event.queued,
    };
    this.log.add(frame.tabId, report);
  }
}

/** The Site of the page the tab shows, if it has one. */
async function siteOfTab(tabId: number): Promise<string | undefined> {
  const tab = await browser.tabs.get(tabId).catch(() => undefined);
  return siteOf(tab?.url ?? "");
}

/** The start of `text`, at most `max` characters, never half a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  return /[\uD800-\uDBFF]/.test(text[max - 1]!) ? text.slice(0, max - 1) : text.slice(0, max);
}

function isDialogEvent(event: unknown): event is DialogEvent {
  const e = event as Partial<DialogEvent> | null;
  return (
    typeof e === "object" &&
    e !== null &&
    (e.kind === "alert" || e.kind === "confirm" || e.kind === "prompt") &&
    typeof e.message === "string" &&
    typeof e.accepted === "boolean" &&
    typeof e.queued === "boolean"
  );
}
