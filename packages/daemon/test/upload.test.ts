import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExtensionMethods, type RpcPeer, type UploadFile } from "@quickbrownfox/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BROWSER_TOOL, callTool } from "../src/engine.ts";
import { Session } from "../src/session.ts";

let root: string;
let home: string;
let allowed: string;
const savedHome = process.env.QUICKBROWNFOX_HOME;

beforeEach(async () => {
  // The real path: on macOS the temporary folder is behind a symbolic link.
  root = await realpath(await mkdtemp(join(tmpdir(), "qbf-upload-")));
  home = join(root, "home");
  allowed = join(root, "allowed");
  await mkdir(home);
  await mkdir(allowed);
  process.env.QUICKBROWNFOX_HOME = home;
});

afterEach(async () => {
  if (savedHome === undefined) delete process.env.QUICKBROWNFOX_HOME;
  else process.env.QUICKBROWNFOX_HOME = savedHome;
  await rm(root, { recursive: true, force: true });
});

const allow = (...folders: string[]) => writeFile(join(home, "upload-folders.json"), JSON.stringify({ folders }));

function fixture() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const extension = {
    async call(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      return { opened: [] };
    },
  } as unknown as RpcPeer;
  const session = new Session("Test App");
  session.currentTab = 7;
  const browser = async (text: string) => {
    const reply = await callTool({ extension: () => extension, extensionPort: 1, session }, BROWSER_TOOL.name, { commands: text });
    return { text: reply.content.map((c) => c.text).join(""), isError: reply.isError === true };
  };
  return { calls, browser };
}

const decoded = (file: UploadFile) => ({ name: file.name, type: file.type, text: Buffer.from(file.data, "base64").toString("utf8") });

describe("upload", () => {
  it("reads files from an allowed folder and sends them to the file input", async () => {
    await allow(allowed);
    await mkdir(join(allowed, "cv"));
    await writeFile(join(allowed, "cv", "cv.pdf"), "%PDF pretend");
    await writeFile(join(allowed, "notes.txt"), "hello notes");
    const { calls, browser } = fixture();

    const reply = await browser(`upload #files ${join(allowed, "cv", "cv.pdf")} ${join(allowed, "notes.txt")}`);

    expect(reply.isError, reply.text).toBe(false);
    expect(reply.text).toMatch(/attached cv\.pdf \(12 bytes\), notes\.txt \(11 bytes\)$/);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe(ExtensionMethods.upload);
    expect(calls[0]!.params).toMatchObject({ tabId: 7, target: { kind: "css", selector: "#files" } });
    expect((calls[0]!.params.files as UploadFile[]).map(decoded)).toEqual([
      { name: "cv.pdf", type: "application/pdf", text: "%PDF pretend" },
      { name: "notes.txt", type: "text/plain", text: "hello notes" },
    ]);
  });

  it("fails with no allowed folder, telling the agent to ask the user to allow one", async () => {
    await writeFile(join(allowed, "notes.txt"), "hello");
    const { calls, browser } = fixture();

    const reply = await browser(`upload #files ${join(allowed, "notes.txt")}`);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/no folder is allowed for upload\. Ask the user to allow one/);
    expect(reply.text).toMatch(/upload-folders\.json/);
    expect(calls).toEqual([]);
  });

  it("refuses a dotfile, a file in a dot-folder, a .. path and a symbolic link out of the folder, and sends nothing", async () => {
    await allow(allowed);
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.txt"), "top secret");
    await writeFile(join(allowed, ".env"), "KEY=1");
    await mkdir(join(allowed, ".ssh"));
    await writeFile(join(allowed, ".ssh", "id"), "key");
    await symlink(join(outside, "secret.txt"), join(allowed, "link.txt"));
    await symlink(outside, join(allowed, "linked-folder"));
    await symlink(join(allowed, ".env"), join(allowed, "env.txt"));
    await writeFile(join(allowed, "fine.txt"), "fine");
    const { calls, browser } = fixture();

    const cases: [string, RegExp][] = [
      [join(allowed, ".env"), /starts with a dot/],
      [join(allowed, ".ssh", "id"), /starts with a dot/],
      [`${allowed}/../outside/secret.txt`, /\.\./],
      [join(allowed, "link.txt"), /symbolic link/],
      [join(allowed, "linked-folder", "secret.txt"), /symbolic link/],
      [join(allowed, "env.txt"), /starts with a dot/],
    ];
    for (const [path, refusal] of cases) {
      // A refused file fails the step, even next to an allowed one.
      const reply = await browser(`upload #files ${join(allowed, "fine.txt")} "${path}"`);
      expect(reply.isError, path).toBe(true);
      expect(reply.text, path).toMatch(refusal);
      expect(reply.text, path).not.toMatch(/top secret|KEY=1/);
    }
    expect(calls).toEqual([]);
  });

  it("allows a symbolic link that stays in an allowed folder, under its own name", async () => {
    await allow(allowed);
    await writeFile(join(allowed, "real.txt"), "real");
    await symlink(join(allowed, "real.txt"), join(allowed, "alias.txt"));
    const { calls, browser } = fixture();

    expect((await browser(`upload #files ${join(allowed, "alias.txt")}`)).isError).toBe(false);
    expect((calls[0]!.params.files as UploadFile[]).map(decoded)).toEqual([{ name: "alias.txt", type: "text/plain", text: "real" }]);
  });

  it("says when a file is missing, or is a folder", async () => {
    await allow(allowed);
    await mkdir(join(allowed, "sub"));
    const { browser } = fixture();

    expect((await browser(`upload #files ${join(allowed, "nope.txt")}`)).text).toMatch(/no file at/);
    expect((await browser(`upload #files ${join(allowed, "sub")}`)).text).toMatch(/is not a file/);
  });

  it("is documented in help, with how to allow a folder", async () => {
    const { browser } = fixture();

    const reply = await browser("help upload");

    expect(reply.text).toMatch(/^Usage: upload <target> <path>\.\.\.$/m);
    expect(reply.text).toContain('upload-folders.json in the QuickBrownFox home');
    expect(reply.text).toContain('{ "folders": ["~/Documents/uploads"] }');
    expect(reply.text).toMatch(/always refuses a file or folder whose name starts with a dot/);
  });

  it("fails on too many files before any step runs", async () => {
    const { calls, browser } = fixture();

    const reply = await browser(`status\nupload #files ${Array.from({ length: 21 }, (_, i) => `/f${i}`).join(" ")}`);

    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/at most 20 files/);
    expect(calls).toEqual([]);
  });
});
