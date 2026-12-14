import { describe, expect, it } from "vitest";
import { checkRealPath, checkUploadPath, parseUploadFolders } from "../src/upload-policy.ts";

const HOME = "/home/jane";
const UPLOADS = "/home/jane/uploads";

describe("upload folders config", () => {
  it("reads absolute folders and folders under ~, normalized", () => {
    expect(parseUploadFolders(JSON.stringify({ folders: ["/srv/files/", "~/uploads", "/srv/a/../b"] }), HOME)).toEqual({
      folders: ["/srv/files", UPLOADS, "/srv/b"],
    });
  });

  it("allows no folder when the file is missing or lists none", () => {
    expect(parseUploadFolders(undefined, HOME)).toEqual({ folders: [] });
    expect(parseUploadFolders(JSON.stringify({ folders: [] }), HOME)).toEqual({ folders: [] });
  });

  it("refuses a file that is not JSON, or lists anything but absolute folders", () => {
    expect(parseUploadFolders("{ folders: ", HOME)).toEqual({ error: expect.stringMatching(/not valid JSON/) });
    expect(parseUploadFolders(JSON.stringify({ folders: "/srv" }), HOME)).toEqual({ error: expect.stringMatching(/"folders"/) });
    expect(parseUploadFolders(JSON.stringify({ folders: [7] }), HOME)).toEqual({ error: expect.stringMatching(/"folders"/) });
    expect(parseUploadFolders(JSON.stringify({ folders: ["uploads"] }), HOME)).toEqual({
      error: expect.stringMatching(/"uploads", which is not an absolute path/),
    });
  });
});

describe("an upload path, as written", () => {
  it("allows a file in an allowed folder, or deeper in it", () => {
    expect(checkUploadPath("/home/jane/uploads/cv.pdf", [UPLOADS], HOME)).toEqual({ allow: true, path: "/home/jane/uploads/cv.pdf" });
    expect(checkUploadPath("~/uploads/2024/photo.png", ["/srv", UPLOADS], HOME)).toEqual({ allow: true, path: "/home/jane/uploads/2024/photo.png" });
  });

  it("refuses everything while no folder is allowed, and says how to allow one", () => {
    const decision = checkUploadPath("/home/jane/uploads/cv.pdf", [], HOME);
    expect(decision).toEqual({ allow: false, message: expect.stringMatching(/no folder is allowed for upload\. Ask the user to allow one/) });
  });

  it("refuses a file outside every allowed folder, and the folder itself", () => {
    expect(checkUploadPath("/home/jane/notes.txt", [UPLOADS], HOME)).toEqual({ allow: false, message: expect.stringMatching(/not in a folder the user allowed/) });
    expect(checkUploadPath("/home/jane/uploads-old/cv.pdf", [UPLOADS], HOME)).toEqual({ allow: false, message: expect.stringMatching(/not in a folder the user allowed/) });
    expect(checkUploadPath("/home/jane/uploads", [UPLOADS], HOME)).toEqual({ allow: false, message: expect.stringMatching(/not in a folder the user allowed/) });
  });

  it("refuses a relative path", () => {
    expect(checkUploadPath("uploads/cv.pdf", [UPLOADS], HOME)).toEqual({ allow: false, message: expect.stringMatching(/absolute path/) });
  });

  it("always refuses a dotfile, and a file in a dot-folder", () => {
    for (const path of ["/home/jane/uploads/.env", "/home/jane/uploads/.ssh/id_ed25519", "/home/jane/uploads/a/.git/config"]) {
      expect(checkUploadPath(path, [UPLOADS], HOME), path).toEqual({ allow: false, message: expect.stringMatching(/starts with a dot/) });
    }
    // Even when the user allowed a dot-folder itself.
    expect(checkUploadPath("/home/jane/.ssh/id_ed25519", ["/home/jane/.ssh"], HOME)).toEqual({
      allow: false,
      message: expect.stringMatching(/starts with a dot/),
    });
  });

  it("refuses any path with a .. in it, even one that ends up in an allowed folder", () => {
    expect(checkUploadPath("/home/jane/uploads/../.ssh/id_ed25519", [UPLOADS], HOME)).toEqual({ allow: false, message: expect.stringMatching(/\.\./) });
    expect(checkUploadPath("/home/jane/uploads/../uploads/cv.pdf", [UPLOADS], HOME)).toEqual({ allow: false, message: expect.stringMatching(/\.\./) });
    expect(checkUploadPath("~/uploads/a/../../secrets.txt", [UPLOADS], HOME)).toEqual({ allow: false, message: expect.stringMatching(/\.\./) });
  });
});

describe("an upload path, once its links are followed", () => {
  it("allows a file whose real path is in an allowed folder", () => {
    expect(checkRealPath("/data/jane/uploads/cv.pdf", ["/srv", "/data/jane/uploads"])).toEqual({ allow: true, path: "/data/jane/uploads/cv.pdf" });
  });

  it("refuses a link that leads out of every allowed folder", () => {
    expect(checkRealPath("/home/jane/notes.txt", ["/home/jane/uploads"])).toEqual({
      allow: false,
      message: expect.stringMatching(/symbolic link.* out of the folders the user allowed/),
    });
  });

  it("refuses a link that leads to a dotfile or into a dot-folder", () => {
    expect(checkRealPath("/home/jane/uploads/.env", ["/home/jane/uploads"])).toEqual({ allow: false, message: expect.stringMatching(/starts with a dot/) });
    expect(checkRealPath("/home/jane/.ssh/id_ed25519", ["/home/jane"])).toEqual({ allow: false, message: expect.stringMatching(/starts with a dot/) });
  });
});
