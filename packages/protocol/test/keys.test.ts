import { describe, expect, it } from "vitest";
import { parseKey } from "../src/keys.ts";

const none = { ctrl: false, shift: false, alt: false, meta: false };

describe("parseKey", () => {
  it.each([
    ["Enter", { key: "Enter", code: "Enter", keyCode: 13, ...none }],
    ["escape", { key: "Escape", code: "Escape", keyCode: 27, ...none }],
    ["Esc", { key: "Escape", code: "Escape", keyCode: 27, ...none }],
    ["Space", { key: " ", code: "Space", keyCode: 32, ...none }],
    ["F12", { key: "F12", code: "F12", keyCode: 123, ...none }],
    ["a", { key: "a", code: "KeyA", keyCode: 65, ...none }],
    ["7", { key: "7", code: "Digit7", keyCode: 55, ...none }],
    ["/", { key: "/", code: "", keyCode: 0, ...none }],
    ["+", { key: "+", code: "", keyCode: 0, ...none }],
    ["Shift+Tab", { key: "Tab", code: "Tab", keyCode: 9, ...none, shift: true }],
    ["Control+a", { key: "a", code: "KeyA", keyCode: 65, ...none, ctrl: true }],
    ["ctrl+Shift+ArrowLeft", { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, ...none, ctrl: true, shift: true }],
    ["Cmd++", { key: "+", code: "", keyCode: 0, ...none, meta: true }],
  ])("reads %s", (name, press) => {
    expect(parseKey(name)).toEqual(press);
  });

  it.each(["", "Foo", "Control+Foo", "Hyper+a", "Shift+Shift+a", "Control+", "ab", "Shift+"])("rejects %j", (name) => {
    expect(parseKey(name)).toBeUndefined();
  });
});
