import { ExtensionMethods } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { describeCall } from "../src/audit.ts";
import { DialogLog } from "../src/dialog-log.ts";
import { answerDialog } from "../src/page-hooks/dialog-answer.ts";

describe("answerDialog", () => {
  it("accepts an alert, and dismisses a confirm or prompt, by default", () => {
    expect(answerDialog("alert", "")).toEqual({ value: undefined, accepted: true, queued: false });
    expect(answerDialog("confirm", "")).toEqual({ value: false, accepted: false, queued: false });
    expect(answerDialog("prompt", "Bob")).toEqual({ value: null, accepted: false, queued: false });
  });

  it("gives a queued answer: a prompt the queued text, or else its default", () => {
    expect(answerDialog("confirm", "", { accept: true })).toEqual({ value: true, accepted: true, queued: true });
    expect(answerDialog("prompt", "Bob", { accept: true, text: "Ada" })).toEqual({ value: "Ada", accepted: true, queued: true });
    expect(answerDialog("prompt", "Bob", { accept: true })).toEqual({ value: "Bob", accepted: true, queued: true });
    expect(answerDialog("prompt", "Bob", { accept: false, text: "Ada" })).toEqual({ value: null, accepted: false, queued: true });
    expect(answerDialog("alert", "", { accept: false })).toEqual({ value: undefined, accepted: false, queued: true });
  });
});

describe("DialogLog", () => {
  const report = (message: string) => ({ kind: "alert" as const, message, answer: "accepted" as const, queued: false });

  it("gives a tab's dialogs since a mark, in order", () => {
    const log = new DialogLog();
    log.add(1, report("before"));
    const mark = log.mark();
    log.add(1, report("one"));
    log.add(2, report("other tab"));
    log.add(1, report("two"));

    expect(log.since(1, mark).map((r) => r.message)).toEqual(["one", "two"]);
    expect(log.since(3, mark)).toEqual([]);
  });

  it("keeps a tab's newest dialogs only, and forgets a closed tab's", () => {
    const log = new DialogLog(2);
    const mark = log.mark();
    for (const message of ["a", "b", "c"]) log.add(1, report(message));
    expect(log.since(1, mark).map((r) => r.message)).toEqual(["b", "c"]);

    log.forget(1);
    expect(log.since(1, mark)).toEqual([]);
  });
});

describe("the audit log", () => {
  it("names a dialog answer, but never a prompt's text", () => {
    expect(describeCall(ExtensionMethods.dialog, { tabId: 1, accept: true })).toBe("dialog accept");
    expect(describeCall(ExtensionMethods.dialog, { tabId: 1, accept: true, text: "Ada" })).toBe("dialog accept (with text)");
    expect(describeCall(ExtensionMethods.dialog, { tabId: 1, accept: false })).toBe("dialog dismiss");
  });
});
