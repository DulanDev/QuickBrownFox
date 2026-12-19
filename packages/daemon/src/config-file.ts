/** Reads and replaces another program's config file, without ever leaving it broken. */
import { constants } from "node:fs";
import { access, chmod, copyFile, lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

/** The file's text, or undefined if there is no such file. Throws if it is there but can't be read. */
export async function readConfigFile(path: string): Promise<string | undefined> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || (await isLink(path))) throw error;
    return undefined;
  }
  // Strict, and keeping a byte order mark: writing the text back must not change any other byte.
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** Whether the path is a symlink, which may point to nothing. */
async function isLink(path: string): Promise<boolean> {
  return lstat(path).then((info) => info.isSymbolicLink(), () => false);
}

/**
 * Replace the file's text in one move, so a crash leaves either the old file or the new
 * one. A file that was there is first copied beside itself, and keeps its permissions.
 * A symlink stays: the file it points to is the one replaced. Returns the backup's path.
 */
export async function writeConfigFile(path: string, text: string): Promise<string | undefined> {
  let target = path;
  let backup: string | undefined;
  let mode = 0o600;
  try {
    target = await realpath(path);
    // A rename would replace even a file its owner made read-only.
    await access(target, constants.W_OK);
    mode = (await stat(target)).mode & 0o777;
    backup = `${target}.backup-${timestamp()}`;
    await copyFile(target, backup, constants.COPYFILE_EXCL);
    await chmod(backup, mode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(dirname(path), { recursive: true });
  }

  const tmp = `${target}.${process.pid}.tmp`;
  try {
    const file = await open(tmp, "wx", 0o600);
    try {
      await file.writeFile(text);
      await file.chmod(mode);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
  return backup;
}

/** The time as `20261219T093000123Z`: safe in a file name on every system. */
const timestamp = () => new Date().toISOString().replace(/[-:.]/g, "");
