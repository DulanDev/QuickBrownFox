/**
 * Which files `upload` may read: the path rules, decided from plain facts.
 * It makes no file-system calls, so every rule can be tested on its own.
 *
 * Upload reads only from folders the user listed in the upload folders file
 * in the QuickBrownFox home (none by default). It always refuses a file or
 * folder whose name starts with a dot, and a path that leaves an allowed
 * folder through `..` or a symbolic link. The caller checks the path as
 * written first, and only then follows its links and checks the real path.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";

/** The upload folders file, in the QuickBrownFox home. */
export const UPLOAD_FOLDERS_FILE = "upload-folders.json";

export type PathDecision = { allow: true; path: string } | { allow: false; message: string };

/** What `help upload` and a refusal for no allowed folder say about allowing one. */
export const ALLOW_FOLDER_HELP =
  `To allow a folder, the user lists it in ${UPLOAD_FOLDERS_FILE} in the QuickBrownFox home\n` +
  "(~/.quickbrownfox, or QUICKBROWNFOX_HOME), such as:\n" +
  '  { "folders": ["~/Documents/uploads"] }\n' +
  "Folders are absolute paths, or start with ~/ for the user's home. The file is read again on every\n" +
  "upload, so a change needs no restart.";

/**
 * The allowed folders, from the upload folders file's text: undefined when
 * there is no such file. Each is absolute and normalized, `~/` expanded to `home`.
 */
export function parseUploadFolders(text: string | undefined, home: string): { folders: string[] } | { error: string } {
  if (text === undefined) return { folders: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: `${UPLOAD_FOLDERS_FILE} is not valid JSON. Ask the user to fix it.\n${ALLOW_FOLDER_HELP}` };
  }
  const listed = (parsed as { folders?: unknown } | null)?.folders;
  if (!Array.isArray(listed) || !listed.every((f): f is string => typeof f === "string")) {
    return { error: `${UPLOAD_FOLDERS_FILE} must have "folders", a list of folder paths. Ask the user to fix it.\n${ALLOW_FOLDER_HELP}` };
  }
  const folders: string[] = [];
  for (const folder of listed) {
    const expanded = expandHome(folder, home);
    if (!isAbsolute(expanded)) {
      return { error: `${UPLOAD_FOLDERS_FILE} lists "${folder}", which is not an absolute path. Ask the user to fix it.\n${ALLOW_FOLDER_HELP}` };
    }
    folders.push(resolve(expanded));
  }
  return { folders };
}

/**
 * Whether `upload` may read the file at `written`, the path as the agent
 * wrote it, before any of its links are followed. Allowed, it gives the path
 * absolute and normalized: the caller then follows its links and asks `checkRealPath`.
 */
export function checkUploadPath(written: string, folders: readonly string[], home: string): PathDecision {
  if (folders.length === 0) {
    return refuse(`no folder is allowed for upload. Ask the user to allow one, then try again.\n${ALLOW_FOLDER_HELP}`);
  }
  const expanded = expandHome(written, home);
  if (!isAbsolute(expanded)) return refuse(`"${written}" is not an absolute path. Give the file's whole path, or one that starts with ~/.`);
  // Refused even when it ends up in an allowed folder: `..` is how a misled agent climbs out of one.
  if (expanded.split(/[\\/]/).includes("..")) return refuse(`"${written}" has .. in it. upload never follows .. in a path: give the file's own path.`);
  const path = resolve(expanded);
  const dotted = refuseDotted(path, written);
  if (dotted) return dotted;
  if (!folders.some((folder) => isInside(path, folder))) {
    return refuse(`"${written}" is not in a folder the user allowed. Allowed folders: ${folders.join(", ")}.`);
  }
  return { allow: true, path };
}

/**
 * Whether `upload` may read the file whose real path, with every symbolic
 * link followed, is `real`; `realFolders` are the allowed folders' real paths.
 * A link inside an allowed folder may lead into another one, but nowhere else.
 */
export function checkRealPath(real: string, realFolders: readonly string[], written = real): PathDecision {
  const dotted = refuseDotted(real, written);
  if (dotted) return dotted;
  if (!realFolders.some((folder) => isInside(real, folder))) {
    return refuse(`"${written}" is a symbolic link, or is in one, that leads out of the folders the user allowed. upload never follows it.`);
  }
  return { allow: true, path: real };
}

/** A refusal if any file or folder on the path has a name that starts with a dot, as `.ssh` and `.env` do. */
function refuseDotted(path: string, written: string): PathDecision | undefined {
  const dotted = path.split(sep).find((name) => name.startsWith("."));
  if (dotted === undefined) return undefined;
  return refuse(
    `"${written}" is or is in ${dotted}, whose name starts with a dot. upload never reads dotfiles or anything in a ` +
      "dot-folder, as they often hold keys and secrets. Don't ask the user to change this.",
  );
}

/** Whether `path` is inside `folder`, and not the folder itself. Both are absolute and normalized. */
function isInside(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

/** `~` or `~/...` as a path under `home`; any other path as it is. Not normalized, so a `..` in it still shows. */
function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return `${home}${sep}${path.slice(2)}`;
  return path;
}

function refuse(message: string): PathDecision {
  return { allow: false, message };
}
