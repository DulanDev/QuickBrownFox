/**
 * What the eval tasks share: a paired App on a task page, and the small steps
 * an agent takes, through the `browser` tool alone.
 */
import { afterEach, expect } from "vitest";
import { pairThroughPopup, startHarness, type App, type BrowserReply, type Firefox, type Harness } from "./harness.ts";

export interface Task {
  app: App;
  firefox: Firefox;
  harness: Harness;
  /** A page's URL in the task's fixture folder on qbf.test. */
  url: (path: string) => string;
}

/**
 * Registers the harness's cleanup, and returns `startTask`: a paired App whose
 * agent tab shows a page from `e2e/fixtures/<folder>` on qbf.test. The user
 * allows Interact there when the agent's first action asks for it.
 */
export function useTasks(folder: string): (page: string) => Promise<Task> {
  let harness: Harness | undefined;
  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });
  return async (page) => {
    const started = await startHarness();
    harness = started;
    const firefox = await started.launchFirefox();
    const app = await started.connectApp("Test App");
    await pairThroughPopup(app, firefox);
    const url = (path: string) => started.siteUrl("qbf.test", `/${folder}/${path}`);
    expect(await app.browser(`goto ${url(page)}`)).toMatchObject({ isError: false });
    await allowInteract(app, firefox, "qbf.test", "click h1");
    return { app, firefox, harness: started, url };
  };
}

/**
 * Runs `action`, which needs Interact on `site`, sees it refused, and allows
 * Interact always for that Site in the popup, as the user would. Interact
 * covers Read too.
 */
export async function allowInteract(app: App, firefox: Firefox, site: string, action: string): Promise<void> {
  const escaped = site.replace(/\./g, "\\.");
  expect((await app.browser(action)).text).toMatch(new RegExp(`no Interact consent for ${escaped}`));
  const popup = await firefox.openPopup();
  await popup.waitForText(new RegExp(`Test App asks to interact with ${escaped}\\. Allow Interact:`));
  await popup.click(`Allow Interact always for ${site}`);
  await popup.waitForText(new RegExp(`Sites agents may act on\\n[^]*\\b${escaped} · always`, "i"));
}

/** Runs command lines that should all succeed, and returns the reply. */
export async function run(app: App, commands: string): Promise<BrowserReply> {
  const reply = await app.browser(commands);
  expect(reply.isError, reply.text).toBe(false);
  return reply;
}

/** The output of one step that should succeed, without its `✓` line. */
export async function output(app: App, line: string): Promise<string> {
  return (await run(app, line)).text.split("\n").slice(1).join("\n");
}

/**
 * The Ref a Snapshot gives the element on the first line that holds `line`,
 * such as `checkbox "Buy milk"`, or matches it as a RegExp. Frame Refs, such
 * as f1e3, count.
 */
export function refIn(snapshot: string, line: string | RegExp): string {
  const found = snapshot.split("\n").find((l) => (typeof line === "string" ? l.includes(line) : line.test(l)) && /\[ref=f?\d*e\d+\]/.test(l));
  const ref = found?.match(/\[ref=(f?\d*e\d+)\]/)?.[1];
  if (!ref) throw new Error(`no Ref for ${line} in:\n${snapshot}`);
  return ref;
}

/** The Ref of the first element on a line matching `line` after the line that matches `after`, as an agent reads a field off its nearby text. */
export function refAfter(snapshot: string, after: string, line: string | RegExp): string {
  const lines = snapshot.split("\n");
  const at = lines.findIndex((l) => l.includes(after));
  if (at < 0) throw new Error(`no line with ${after} in:\n${snapshot}`);
  return refIn(lines.slice(at + 1).join("\n"), line);
}
