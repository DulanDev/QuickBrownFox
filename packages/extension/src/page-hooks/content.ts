/**
 * The page-hooks content script: the background registers it to run at
 * document_start in every frame while any Session has agent tabs, before the
 * page's own scripts. Each hook replaces what it needs in the page here.
 * In an agent tab whose page loaded while it was not registered, the
 * background runs it later, in every frame: those that have it already are left as they are.
 */
import { hookConsole } from "./console.ts";
import { hookDialogs } from "./dialogs.ts";
import { startFrame } from "./frame.ts";
import { hookPopups } from "./popups.ts";

/** Set in the content scripts' own global, which the page can't see, once this frame has its hooks. */
const scope = globalThis as { qbfPageHooks?: true };

if (scope.qbfPageHooks === undefined) {
  scope.qbfPageHooks = true;
  const frame = startFrame();
  hookDialogs(frame);
  hookConsole(frame);
  hookPopups(frame);
}
