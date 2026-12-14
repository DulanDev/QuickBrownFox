/**
 * Reads the files an `upload` names, under the path rules in `upload-policy.ts`:
 * each path is checked as written before the file system is touched, then
 * again once its symbolic links are followed, and only then read.
 */
import { constants } from "node:fs";
import { open, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { MAX_UPLOAD_BYTES, type UploadFile } from "@quickbrownfox/protocol";
import { homeDir } from "./home.ts";
import { checkRealPath, checkUploadPath, parseUploadFolders, UPLOAD_FOLDERS_FILE } from "./upload-policy.ts";

/** Reads the files at `paths`, in order, or throws with why one can't be uploaded. Nothing is read until every path passes. */
export async function readUploadFiles(paths: readonly string[]): Promise<UploadFile[]> {
  const folders = await allowedFolders();
  const realFolders = (await Promise.all(folders.map((f) => realpath(f).catch(() => undefined)))).filter((f) => f !== undefined);
  const found: { name: string; real: string; size: number; dev: number; ino: number }[] = [];
  for (const written of paths) {
    const checked = checkUploadPath(written, folders, homedir());
    if (!checked.allow) throw new Error(checked.message);
    let real: string;
    try {
      real = await realpath(checked.path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") throw new Error(`there is no file at "${written}".`);
      throw new Error(`could not read "${written}" (${code ?? "unknown error"}).`);
    }
    const followed = checkRealPath(real, realFolders, written);
    if (!followed.allow) throw new Error(followed.message);
    const stats = await stat(real);
    if (!stats.isFile()) throw new Error(`"${written}" is not a file.`);
    found.push({ name: basename(checked.path), real, size: stats.size, dev: stats.dev, ino: stats.ino });
  }
  const total = found.reduce((sum, f) => sum + f.size, 0);
  if (total > MAX_UPLOAD_BYTES) {
    throw new Error(`these files are ${describeSize(total)} in all: upload attaches at most ${describeSize(MAX_UPLOAD_BYTES)} at once.`);
  }
  return Promise.all(found.map(async (file) => ({ name: file.name, type: mediaTypeOf(file.name), data: (await readChecked(file, paths)).toString("base64") })));
}

/**
 * Reads the file that was checked, and no other: it is opened without
 * following a link, and must be the same file (device and inode) as the one
 * checked, so a folder on its path swapped for a link since then is refused.
 */
async function readChecked(file: { real: string; dev: number; ino: number }, paths: readonly string[]): Promise<Buffer> {
  const changed = () => new Error(`a file changed while upload read it. Try again: ${paths.join(", ")}`);
  const handle = await open(file.real, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => {
    throw changed();
  });
  try {
    const stats = await handle.stat();
    if (stats.dev !== file.dev || stats.ino !== file.ino || !stats.isFile()) throw changed();
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** The allowed folders, from the upload folders file in the QuickBrownFox home. */
async function allowedFolders(): Promise<string[]> {
  let text: string | undefined;
  try {
    text = await readFile(join(homeDir(), UPLOAD_FOLDERS_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`could not read ${UPLOAD_FOLDERS_FILE}: ${(error as Error).message}`);
  }
  const parsed = parseUploadFolders(text, homedir());
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed.folders;
}

/** A size as a person reads it: bytes, KB or MB. */
export function describeSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} byte${bytes === 1 ? "" : "s"}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** Media types by file extension, for the common kinds a form asks for. */
const MEDIA_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".csv": "text/csv",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".gif": "image/gif",
  ".htm": "text/html",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".md": "text/markdown",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xml": "application/xml",
  ".zip": "application/zip",
};

/** A file's media type, from its extension; "" when unknown, as a browser leaves it. */
function mediaTypeOf(name: string): string {
  return MEDIA_TYPES[extname(name).toLowerCase()] ?? "";
}
