import { ErrorCodes, RpcError } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { describeResult, type AuditEntry } from "../src/audit-view.ts";
import { MAX_AGE_MS, MAX_ENTRIES, MAX_REASON_CHARS, describeCall, entryFor, insert, trim } from "../src/audit.ts";

const session = { id: "s-0123456789abcdef", app: "Test App" };
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 10, 12);

const entry = (time: number, command = "get text"): AuditEntry => ({
  time,
  app: "Test App",
  session: session.id,
  command,
  result: { ok: true },
});

describe("describeCall", () => {
  it.each([
    ["tab.navigate", { session, tabId: 3, url: "https://example.com/a" }, "goto https://example.com/a"],
    ["tab.history", { session, tabId: 3, action: "back" }, "back"],
    ["tab.history", { session, tabId: 3, action: "reload" }, "reload"],
    ["tab.info", { session, tabId: 3, what: "url" }, "get url"],
    ["tab.info", { session, tabId: 3, what: "title" }, "get title"],
    ["tab.info", { session, tabId: 3 }, "get url and title"],
    ["page.text", { session, tabId: 3 }, "get text"],
    ["page.text", { session, tabId: 3, target: { kind: "ref", ref: "e12", document: "d" } }, "get text e12"],
    ["page.text", { session, tabId: 3, target: { kind: "ref", ref: "e12; rm -rf" } }, "get text ?"],
    ["page.value", { session, tabId: 3, target: { kind: "ref", ref: "e5" } }, "get value e5"],
    ["page.value", { session, tabId: 3 }, "get value ?"],
    ["page.links", { session, tabId: 3 }, "get links"],
    ["page.markdown", { session, tabId: 3 }, "get markdown"],
    ["page.markdown", { session, tabId: 3, target: { kind: "css", selector: "#post" }, offset: 20000 }, "get markdown #post --offset 20000"],
    ["page.text", { session, tabId: 3, offset: 20000 }, "get text --offset 20000"],
    ["page.links", { session, tabId: 3, target: { kind: "css", selector: "#results" }, offset: 512 }, "get links #results --offset 512"],
    ["page.value", { session, tabId: 3, target: { kind: "ref", ref: "e5" }, offset: 20000 }, "get value e5 --offset 20000"],
    ["page.text", { session, tabId: 3, offset: "1; rm -rf" }, "get text"],
    ["page.links", { session, tabId: 3, target: { kind: "css", selector: "#results" } }, "get links #results"],
    ["page.text", { session, tabId: 3, target: { kind: "role", role: "button", name: "Go" } }, "get text getByRole('button', {name: 'Go'})"],
    ["page.value", { session, tabId: 3, target: { kind: "css", selector: "#email" } }, "get value #email"],
    ["page.count", { session, tabId: 3, target: { kind: "label", text: "Email" } }, "get count getByLabel('Email')"],
    ["page.count", { session, tabId: 3, target: { kind: "label" } }, "get count ?"],
    ["page.snapshot", { session, tabId: 3 }, "snapshot"],
    ["tab.requests", { session, tabId: 3 }, "requests"],
    ["tab.requests", { session, tabId: 3, id: 12 }, "requests 12"],
    ["tab.requests", { session, tabId: 3, id: 12, body: true }, "requests 12 --body"],
    ["tab.requests", { session, tabId: 3, filter: { failed: true, type: "fetch", method: "post", url: "/api" } }, 'requests --failed --type fetch --method "post" --url "/api"'],
    ["tab.requests", { session, tabId: 3, filter: { type: "bogus" } }, "requests"],
    ["page.snapshot", { session, tabId: 3, interactive: true, depth: 2 }, "snapshot -i --depth 2"],
    ["page.snapshot", { session, tabId: 3, interactive: "yes", depth: "2; rm" }, "snapshot"],
    ["page.find", { session, tabId: 3, query: "Sign in" }, 'find "Sign in"'],
    ["page.find", { session, tabId: 3, query: 'say "hi"\nnow' }, 'find "say \\"hi\\"\\nnow"'],
    ["page.find", { session, tabId: 3, query: "x".repeat(150) }, `find "${"x".repeat(100)}…"`],
    ["page.find", { session, tabId: 3 }, "find ?"],
    ["page.click", { session, tabId: 3, target: { kind: "ref", ref: "f1e3", document: "d1" } }, "click f1e3"],
    ["page.click", { session, tabId: 3, target: { kind: "role", role: "button", name: "Go" } }, "click getByRole('button', {name: 'Go'})"],
    ["page.click", { session, tabId: 3, target: { kind: "nonsense" } }, "click ?"],
    ["page.dblclick", { session, tabId: 3, target: { kind: "ref", ref: "e7", document: "d1" } }, "dblclick e7"],
    ["page.hover", { session, tabId: 3, target: { kind: "css", selector: "#menu" } }, "hover #menu"],
    ["page.drag", { session, tabId: 3, target: { kind: "ref", ref: "e3", document: "d1" }, to: { kind: "css", selector: "#done" } }, "drag e3 #done"],
    ["page.drag", { session, tabId: 3, target: { kind: "ref", ref: "e3", document: "d1" }, to: "x" }, "drag e3 ?"],
    ["page.select", { session, tabId: 3, target: { kind: "ref", ref: "e2", document: "d1" }, options: ["Red", "Blue"] }, "select e2 (2 options)"],
    ["page.check", { session, tabId: 3, target: { kind: "ref", ref: "e4", document: "d1" }, checked: true }, "check e4"],
    ["page.check", { session, tabId: 3, target: { kind: "ref", ref: "e4", document: "d1" }, checked: false }, "uncheck e4"],
    ["page.scroll", { session, tabId: 3, direction: "down" }, "scroll down"],
    ["page.scroll", { session, tabId: 3, direction: "up", pixels: 300 }, "scroll up 300"],
    ["page.scroll", { session, tabId: 3, target: { kind: "ref", ref: "e5", document: "d1" } }, "scroll e5"],
    ["page.scroll", { session, tabId: 3, target: { kind: "css", selector: "#list" }, direction: "down" }, "scroll #list down"],
    ["page.wait", { session, ms: 500 }, "wait 500"],
    ["page.wait", { session, tabId: 3, text: "Item 40" }, 'wait --text "Item 40"'],
    ["page.wait", { session, tabId: 3, target: { kind: "ref", ref: "e9", document: "d1" } }, "wait e9"],
    ["page.fill", { session, tabId: 3, target: { kind: "ref", ref: "e5", document: "d1" }, text: "Jane" }, "fill e5"],
    ["page.fill", { session, tabId: 3, target: { kind: "label", text: "Search" }, text: "cats", submit: true }, "fill getByLabel('Search') --submit"],
    ["page.type", { session, tabId: 3, target: { kind: "ref", ref: "e5", document: "d1" }, text: "Jane" }, "type e5"],
    ["page.press", { session, tabId: 3, key: "Enter" }, "press Enter"],
    ["page.press", { session, tabId: 3, target: { kind: "ref", ref: "e5" }, key: "Shift+Tab" }, "press e5 Shift+Tab"],
    ["page.press", { session, tabId: 3, key: "Shift+Tab; rm -rf" }, "press ?"],
    [
      "page.upload",
      { session, tabId: 3, target: { kind: "ref", ref: "e9", document: "d1" }, files: [{ name: "cv.pdf", type: "application/pdf", data: "U0VDUkVU" }, { name: "a b.png", type: "", data: "" }] },
      'upload e9 cv.pdf "a b.png"',
    ],
    ["page.upload", { session, tabId: 3, target: { kind: "ref", ref: "e9" }, files: [{ name: ".env", data: "" }, { name: 7 }] }, "upload e9 ? ?"],
    ["page.screenshot", { session, tabId: 3 }, "screenshot"],
    ["page.screenshot", { session, tabId: 3, full: true }, "screenshot --full"],
    ["page.screenshot", { session, tabId: 3, target: { kind: "ref", ref: "e5", document: "d1" } }, "screenshot e5"],
    ["tab.list", { session }, "tab list"],
    ["tab.list", { session, tabId: 3 }, "tab select 3"],
    ["tab.close", { session, tabId: 3 }, "tab close 3"],
  ])("names %s %j as %s", (method, params, command) => {
    expect(describeCall(method, params)).toBe(command);
  });

  it("names a download by its URL or target, and once it finished, where the file went", () => {
    const url = "https://qbf.test/files/report.csv";
    expect(describeCall("tab.download", { session, tabId: 3, url })).toBe(`download ${url}`);
    expect(describeCall("tab.download", { session, tabId: 3, url }, { url, path: "/d/report.csv", bytes: 9 })).toBe(
      `download ${url} → /d/report.csv`,
    );
    const target = { kind: "ref", ref: "e4", document: "d1" };
    expect(describeCall("tab.download", { session, tabId: 3, target })).toBe("download e4");
    expect(describeCall("tab.download", { session, tabId: 3, target }, { url, path: "/d/report(1).csv", bytes: 9 })).toBe(
      `download e4 (${url}) → /d/report(1).csv`,
    );
  });

  it("names an upload's files but never carries their content", () => {
    const files = [{ name: "notes.txt", type: "text/plain", data: Buffer.from("top secret notes").toString("base64") }];
    const command = describeCall("page.upload", { session, tabId: 3, target: { kind: "ref", ref: "e9" }, files });
    expect(command).toBe("upload e9 notes.txt");
    expect(command).not.toContain(files[0]!.data);
  });

  it("keeps at most five of an upload's file names, each cut short", () => {
    const files = Array.from({ length: 7 }, (_, i) => ({ name: `${"n".repeat(200)}${i}.txt`, type: "", data: "" }));
    const command = describeCall("page.upload", { session, tabId: 3, target: { kind: "ref", ref: "e9" }, files });
    expect(command).toBe(`upload e9 ${Array(5).fill(`${"n".repeat(59)}…`).join(" ")} (+2 more)`);
  });

  it("never carries typed or filled text, whatever the call holds", () => {
    const typed = "hunter2-secret";
    for (const method of ["page.fill", "page.type", "tab.history", "tab.info", "page.text", "page.value", "tab.list", "page.snapshot"]) {
      const command = describeCall(method, { session, tabId: 3, text: typed, value: typed, action: typed, target: typed });
      expect(command).not.toContain(typed);
    }
  });
});

describe("entryFor", () => {
  const call = { time: NOW, session, method: "page.text", params: { session, tabId: 3 }, site: "qbf.test" };

  it("records time, App, Session, command, Site and ok", () => {
    expect(entryFor(call)).toEqual({
      time: NOW,
      app: "Test App",
      session: session.id,
      command: "get text",
      site: "qbf.test",
      result: { ok: true },
    });
  });

  it("records a refusal with its code and reason", () => {
    const refusal = new RpcError(ErrorCodes.noConsent, "no Read consent for qbf.test.");
    expect(entryFor(call, refusal).result).toEqual({
      ok: false,
      code: "NO_CONSENT",
      reason: "no Read consent for qbf.test.",
    });
  });

  it("records where a finished download went, but not for a failed one", () => {
    const download = { ...call, method: "tab.download", params: { session, tabId: 3, url: "https://qbf.test/r.csv" } };
    const result = { url: "https://qbf.test/r.csv", path: "/d/r.csv", bytes: 3 };
    expect(entryFor(download, undefined, result).command).toBe("download https://qbf.test/r.csv → /d/r.csv");
    expect(entryFor(download, new Error("x"), result).command).toBe("download https://qbf.test/r.csv");
  });

  it("leaves out the Site of a call about none", () => {
    expect(entryFor({ ...call, site: undefined })).not.toHaveProperty("site");
  });

  it("leaves a call's typed text out of its reason, even if an error repeats it", () => {
    const typed = 'my "secret" pass';
    const fill = { ...call, method: "page.fill", params: { session, tabId: 3, target: { kind: "ref", ref: "e5" }, text: typed } };
    const { result } = entryFor(fill, new Error(`could not type ${typed} (${JSON.stringify(typed)})`));
    expect(result).toEqual({ ok: false, code: "INTERNAL", reason: "could not type *** (\"***\")" });
  });

  it("caps a long reason", () => {
    const { result } = entryFor(call, new Error("x".repeat(5_000)));
    expect(result.ok === false && result.reason.length).toBeLessThanOrEqual(MAX_REASON_CHARS);
  });
});

describe("insert", () => {
  it("keeps entries in time order when a call finishes after a later one started", () => {
    const log = [entry(1), entry(3), entry(5)];
    expect(insert(log, entry(4)).map((e) => e.time)).toEqual([1, 3, 4, 5]);
    expect(insert(log, entry(6)).map((e) => e.time)).toEqual([1, 3, 5, 6]);
    expect(insert(log, entry(0)).map((e) => e.time)).toEqual([0, 1, 3, 5]);
  });
});

describe("trim", () => {
  it("keeps entries up to 30 days old, and drops older ones", () => {
    const kept = trim([entry(NOW - 31 * DAY), entry(NOW - MAX_AGE_MS - 1), entry(NOW - MAX_AGE_MS), entry(NOW)], NOW);
    expect(kept.map((e) => e.time)).toEqual([NOW - MAX_AGE_MS, NOW]);
  });

  it("keeps only the newest 10,000 entries", () => {
    expect(MAX_ENTRIES).toBe(10_000);
    const entries = Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => entry(NOW - DAY + i));
    const kept = trim(entries, NOW);
    expect(kept).toHaveLength(10_000);
    expect(kept[0]!.time).toBe(NOW - DAY + 5);
    expect(kept.at(-1)!.time).toBe(NOW - DAY + MAX_ENTRIES + 4);
  });
});

describe("describeResult", () => {
  it.each([
    [{ ok: true } as const, "ok"],
    [{ ok: false, code: "NO_CONSENT", reason: "no Read consent for qbf.test." } as const, "refused: no Read consent for qbf.test."],
    [{ ok: false, code: "REFUSED", reason: "refused: QuickBrownFox never opens about: pages." } as const, "refused: QuickBrownFox never opens about: pages."],
    [{ ok: false, code: "NOT_AGENT_TAB", reason: "this tab is not one of this Session's agent tabs." } as const, "refused: this tab is not one of this Session's agent tabs."],
    [{ ok: false, code: "BLOCKED", reason: "qbf.test is blocked by the user." } as const, "refused: qbf.test is blocked by the user."],
    [{ ok: false, code: "STOPPED", reason: "Stopped by the user." } as const, "refused: Stopped by the user."],
    [{ ok: false, code: "TIMEOUT", reason: "the page did not finish loading." } as const, "failed: the page did not finish loading."],
  ])("words %j as %s", (result, words) => {
    expect(describeResult(result)).toBe(words);
  });
});

describe("describeCall: eval", () => {
  const secret = "fetch('/api', { headers: { Authorization: 'Bearer sk-live-1234' } })";

  it("names a script by a short hash, never by the script", () => {
    const command = describeCall("page.eval", { tabId: 1, script: secret });
    expect(command).toMatch(/^eval \(script [0-9a-f]{8}\)$/);
    expect(command).not.toContain("sk-live");
    expect(command).not.toContain("fetch");
  });

  it("gives the same script the same hash, and another script another", () => {
    const hash = (script: string) => describeCall("page.eval", { script });
    expect(hash(secret)).toBe(hash(secret));
    expect(hash("document.title")).not.toBe(hash(secret));
    expect(hash("document.title")).not.toBe(hash("document.titlf"));
  });

  it("shows ? for a script that is not text", () => {
    expect(describeCall("page.eval", { script: 42 })).toBe("eval ?");
  });
});

describe("entryFor: eval", () => {
  const script = "sk_live_abc + leak()";
  const call = { time: NOW, session, method: "page.eval", params: { session, tabId: 3, script }, site: "qbf.test" };

  it("keeps no text of the error a script threw, which may repeat the script", () => {
    const thrown = new RpcError(ErrorCodes.scriptError, "the script threw ReferenceError: sk_live_abc is not defined");
    const { result } = entryFor(call, thrown);
    expect(result).toEqual({ ok: false, code: "SCRIPT_ERROR", reason: "the script threw an error, whose text the log does not keep." });
  });

  it("never keeps the script in another reason", () => {
    const { result } = entryFor(call, new Error(`odd: ${script}`));
    expect(JSON.stringify(result)).not.toContain("sk_live_abc");
  });
});
