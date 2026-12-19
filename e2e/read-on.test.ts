import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App on /text/parts.html on qbf.test, with Read consent. */
async function onPage(): Promise<App> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  await app.browser(`goto ${harness.siteUrl("qbf.test", "/text/parts.html")}\nget text`);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  return app;
}

/** Runs `command`, then the command in each part's note, until a part has none: the parts, without their notes. */
async function readThrough(app: App, command: string): Promise<string[]> {
  const parts: string[] = [];
  for (let next: string | undefined = command; next !== undefined; ) {
    const reply = await app.browser(next);
    expect(reply.isError).toBe(false);
    expect(reply.text.startsWith(`✓ ${next}\n`)).toBe(true);
    const body = reply.text.slice(`✓ ${next}\n`.length);
    const note = /\n\[(?:text|value) cut at [\d,]+ characters: [\d,]+ more not shown\. Read on with `(.*)`\]$/.exec(body);
    parts.push(note ? body.slice(0, note.index) : body);
    next = note?.[1];
    if (parts.length > 10) throw new Error("reading on never ends");
  }
  return parts;
}

describe("reading on with --offset", () => {
  it("gives a long text in parts that join up to the whole, following the command in each note", async () => {
    const app = await onPage();
    const lines = Array.from({ length: 700 }, (_, i) => `Job ${i + 1}: écrire du code 😀`).join("\n");
    const whole = `${lines}\n\n${"😀".repeat(15000)}a${"😀".repeat(5000)}\nThe end`;

    const parts = await readThrough(app, "get text #text");

    expect(parts.length).toBeGreaterThan(2);
    expect(parts.join("") === whole).toBe(true);
    expect((await readThrough(app, "get value #notes")).join("") === `a${"😀".repeat(12000)}`).toBe(true);

    expect((await app.browser("get text #text --offset 900000")).text).toBe(
      `✓ get text #text --offset 900000\n(nothing at offset 900000: the text is ${whole.length.toLocaleString("en-US")} characters long)`,
    );

    // Two parts in one call are over the call's own cap: its note goes on from what it really showed.
    const second = `get text #text --offset ${parts[0]!.length}`;
    const both = (await app.browser(`get text #text\n${second}`)).text;
    expect(both.length).toBeLessThanOrEqual(25_000);
    const note = /\n\[output cut at 25,000 characters: [\d,]+ more not shown\. Read on from there with `(.*)`\]$/.exec(both)!;
    const shown = both.slice(both.indexOf(`✓ ${second}\n`) + `✓ ${second}\n`.length, note.index);
    const rest = await readThrough(app, note[1]!);
    expect([parts[0], shown, ...rest].join("") === whole).toBe(true);

    // A secret field is refused wherever the read would start.
    const secret = await app.browser("get value #password --offset 3");
    expect(secret.isError).toBe(true);
    expect(secret.text).toMatch(/#password is a password field: QuickBrownFox never reads its value/);
    expect(secret.text).not.toMatch(/horse/);
  });
});
