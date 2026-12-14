/**
 * The page-hooks content script: the background registers it to run at
 * document_start in every frame while any Session has agent tabs, before the
 * page's own scripts. Each hook replaces what it needs in the page here.
 */
import { hookDialogs } from "./dialogs.ts";
import { startFrame } from "./frame.ts";

const frame = startFrame();
hookDialogs(frame);
