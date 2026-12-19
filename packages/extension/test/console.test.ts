import { ExtensionMethods, MAX_CONSOLE_LISTED, MAX_CONSOLE_TEXT_CHARS } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { describeCall } from "../src/audit.ts";
import { ConsoleLog } from "../src/console-log.ts";
import { formatArgs, sourceOf } from "../src/page-hooks/console-format.ts";
import type { ConsoleEvent, FrameEntry } from "../src/page-hooks/console.ts";

const TOP = "http://qbf.test/page.html";
let clock = 0;
const entry = (text: string, level: FrameEntry["level"] = "log"): FrameEntry => ({ level, text, at: ++clock });
const event = (document: string, entries: FrameEntry[], dropped = 0): ConsoleEvent => ({ document, entries, dropped });
const all = () => true;

describe("formatArgs", () => {
  it("joins the arguments with spaces, as the console shows them", () => {
    expect(formatArgs(["a", 1, true, null, undefined])).toBe("a 1 true null undefined");
    expect(formatArgs([{ a: 1, b: [2, "x"] }])).toBe('{"a":1,"b":[2,"x"]}');
    expect(formatArgs([new TypeError("bad")])).toBe("TypeError: bad");
    expect(formatArgs([])).toBe("");
  });

  it("fills in %s, %d, %i, %f, %o and %O, and drops %c styles", () => {
    expect(formatArgs(["%s has %d items, %i%%", "cart", 3.7, 4.2])).toBe("cart has 3 items, 4%");
    expect(formatArgs(["%cstyled", "color: red", "after"])).toBe("styled after");
    expect(formatArgs(["%o and %O", [1], { x: 1 }])).toBe('[1] and {"x":1}');
    expect(formatArgs(["%f", 1.5])).toBe("1.5");
    expect(formatArgs(["%s and %s", "one"])).toBe("one and %s");
  });

  it("never throws, whatever the page passes", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const hostile = {
      toString() {
        throw new Error("no");
      },
      toJSON() {
        throw new Error("no");
      },
    };
    expect(formatArgs([cyclic])).toBe("[object Object]");
    expect(formatArgs([hostile])).toBe("[object Object]");
    expect(formatArgs([Symbol("s"), 10n, () => 1])).toBe("Symbol(s) 10 function");
  });

  it("cuts a long message", () => {
    expect(formatArgs(["x".repeat(MAX_CONSOLE_TEXT_CHARS * 2)])).toHaveLength(MAX_CONSOLE_TEXT_CHARS);
  });
});

describe("sourceOf", () => {
  it("takes the first frame of the page's own code from a stack", () => {
    const stack = ["wrapper@moz-extension://abc/page-hooks.js:10:3", "logIt@http://qbf.test/app.js:12:5", "@http://qbf.test/page.html:3:1", ""].join("\n");
    expect(sourceOf(stack)).toBe("http://qbf.test/app.js:12:5");
    expect(sourceOf("wrapper@moz-extension://abc/page-hooks.js:10:3\n")).toBeUndefined();
    expect(sourceOf(undefined)).toBeUndefined();
  });
});

describe("ConsoleLog", () => {
  it("keeps the page's messages in the order they were logged", () => {
    const log = new ConsoleLog();
    const [a, b, c] = [entry("one"), entry("two", "warn"), entry("three", "error")];
    // Events may be handled out of order: the time each was logged decides.
    log.add(0, TOP, event("d1", [a, c]));
    log.add(0, TOP, event("d1", [b]));
    expect(log.list({}, all)).toEqual({
      kind: "list",
      entries: [
        { level: "log", text: "one" },
        { level: "warn", text: "two" },
        { level: "error", text: "three" },
      ],
      matched: 3,
      dropped: 0,
      hidden: 0,
    });
  });

  it("starts afresh for a new document, and drops late messages of the page before", () => {
    const log = new ConsoleLog();
    log.add(0, TOP, event("d1", [entry("old")]));
    log.add(0, TOP, event("d2", [entry("new")]));
    log.add(0, TOP, event("d1", [entry("late old")]));
    expect(log.list({}, all).entries).toEqual([{ level: "log", text: "new" }]);
  });

  it("forgets the page once the top frame shows another, before that page's first batch, or one without hooks", () => {
    const log = new ConsoleLog();
    log.add(0, TOP, event("d1", [entry("old")]));
    log.showing("d1");
    expect(log.list({}, all).entries).toEqual([{ level: "log", text: "old" }]);

    log.showing("d2");
    expect(log.list({}, all).entries).toEqual([]);
    log.add(0, TOP, event("d1", [entry("late old")]));
    log.add(0, TOP, event("d2", [entry("new")]));
    expect(log.list({}, all).entries).toEqual([{ level: "log", text: "new" }]);

    log.showing(undefined);
    expect(log.list({}, all).entries).toEqual([]);
  });

  it("keeps a frame's messages that came before the top frame's first batch", () => {
    const log = new ConsoleLog();
    log.add(3, "http://qbf.test/frame.html", event("f1", [entry("framed")]));
    log.add(0, TOP, event("d1", [entry("top")]));
    log.showing("d1");
    expect(log.list({}, all).entries.map((e) => e.text)).toEqual(["framed", "top"]);
  });

  it("lists only errors with errors", () => {
    const log = new ConsoleLog();
    log.add(0, TOP, event("d1", [entry("fine"), entry("bad", "error"), entry("careful", "warn")]));
    expect(log.list({ errors: true }, all)).toMatchObject({ entries: [{ text: "bad" }], matched: 1 });
  });

  it("keeps at most `max` messages, and counts those let go, in the frame too", () => {
    const log = new ConsoleLog(5);
    log.add(0, TOP, event("d1", Array.from({ length: 8 }, (_, i) => entry(`m${i}`)), 4));
    const listed = log.list({}, all);
    expect(listed.entries.map((e) => e.text)).toEqual(["m3", "m4", "m5", "m6", "m7"]);
    expect(listed.dropped).toBe(7);
  });

  it("lists the newest MAX_CONSOLE_LISTED that match, newest last", () => {
    const log = new ConsoleLog();
    log.add(0, TOP, event("d1", Array.from({ length: MAX_CONSOLE_LISTED + 10 }, (_, i) => entry(`m${i}`))));
    const listed = log.list({}, all);
    expect(listed.entries).toHaveLength(MAX_CONSOLE_LISTED);
    expect(listed.entries.at(-1)!.text).toBe(`m${MAX_CONSOLE_LISTED + 9}`);
    expect(listed.matched).toBe(MAX_CONSOLE_LISTED + 10);
  });

  it("shows a frame's messages only if the agent may read it, and counts the rest", () => {
    const log = new ConsoleLog();
    log.add(0, TOP, event("d1", [entry("top")]));
    log.add(3, "http://other.test/frame.html", event("f1", [entry("framed")]));
    expect(log.frameUrls()).toEqual(["http://other.test/frame.html"]);
    expect(log.list({}, () => false)).toMatchObject({ entries: [{ text: "top" }], hidden: 1 });
    expect(log.list({}, () => true).entries.map((e) => e.text)).toEqual(["top", "framed"]);
  });

  it("empties on clear, and says how many went", () => {
    const log = new ConsoleLog();
    log.add(0, TOP, event("d1", [entry("a"), entry("b")]));
    expect(log.clear()).toBe(2);
    log.add(0, TOP, event("d1", [entry("c")]));
    expect(log.list({}, all).entries).toEqual([{ level: "log", text: "c" }]);
  });

  it("keeps a source location when there is one", () => {
    const log = new ConsoleLog();
    log.add(0, TOP, event("d1", [{ ...entry("x"), source: "http://qbf.test/a.js:1:2" }]));
    expect(log.list({}, all).entries).toEqual([{ level: "log", text: "x", source: "http://qbf.test/a.js:1:2" }]);
  });
});

describe("describeCall for console", () => {
  const session = { id: "s1", app: "Test App" };
  it("names the flags", () => {
    expect(describeCall(ExtensionMethods.console, { session, tabId: 3 })).toBe("console");
    expect(describeCall(ExtensionMethods.console, { session, tabId: 3, errors: true })).toBe("console --errors");
    expect(describeCall(ExtensionMethods.console, { session, tabId: 3, clear: true })).toBe("console --clear");
  });
});
