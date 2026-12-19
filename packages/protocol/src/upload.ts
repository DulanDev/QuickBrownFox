import type { ClickParams } from "./methods.ts";

/** A file to attach, as the Daemon read it from a folder the user allowed. */
export interface UploadFile {
  /** The file's name, without its folder: never one that starts with a dot. */
  name: string;
  /** Its media type, such as `application/pdf`, or "" if not known. */
  type: string;
  /** Its content, base64. */
  data: string;
}

export interface UploadParams extends ClickParams {
  files: UploadFile[];
}

/** The most files one `upload` attaches. */
export const MAX_UPLOAD_FILES = 20;
/** The most bytes one `upload` attaches, all its files together. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** The longest file name an upload takes. */
export const MAX_UPLOAD_NAME_CHARS = 255;

/** A file name `upload` may attach: a plain name, not empty, with no folder and no leading dot. */
export function isUploadName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= MAX_UPLOAD_NAME_CHARS &&
    !value.startsWith(".") &&
    !/[\\/\u0000-\u001f]/.test(value)
  );
}

/** Files `upload` can attach: 1 to MAX_UPLOAD_FILES well-formed files, at most MAX_UPLOAD_BYTES in all. */
export function isUploadFiles(value: unknown): value is UploadFile[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_UPLOAD_FILES) return false;
  let bytes = 0;
  for (const file of value as Partial<UploadFile>[]) {
    if (typeof file !== "object" || file === null || !isUploadName(file.name)) return false;
    if (typeof file.type !== "string" || file.type.length > 255 || !/^[\w.+\-/;= ]*$/.test(file.type)) return false;
    if (typeof file.data !== "string" || !/^[A-Za-z\d+/]*={0,2}$/.test(file.data)) return false;
    bytes += Math.floor((file.data.length * 3) / 4);
  }
  return bytes <= MAX_UPLOAD_BYTES + 2 * value.length;
}
