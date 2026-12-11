import { describe, expect, it } from "vitest";
import { groupTitle, MAX_GROUP_TITLE_CHARS } from "../src/group-title.ts";

describe("groupTitle", () => {
  it("is QBF and the App's name when no group has it", () => {
    expect(groupTitle("claude-code", [])).toBe("QBF - claude-code");
    expect(groupTitle("claude-code", ["QBF - Claude Desktop", "Work"])).toBe("QBF - claude-code");
  });

  it("numbers the group of a second Session of the same App", () => {
    expect(groupTitle("claude-code", ["QBF - claude-code"])).toBe("QBF - claude-code (2)");
    expect(groupTitle("claude-code", ["QBF - claude-code", "QBF - claude-code (2)"])).toBe("QBF - claude-code (3)");
  });

  it("takes the lowest free number", () => {
    expect(groupTitle("claude-code", ["QBF - claude-code", "QBF - claude-code (3)"])).toBe("QBF - claude-code (2)");
    expect(groupTitle("claude-code", ["QBF - claude-code (2)"])).toBe("QBF - claude-code");
  });

  it("cuts a long App name so the whole title, number included, fits", () => {
    const app = "a".repeat(80);
    const first = groupTitle(app, []);
    expect(first).toBe(`QBF - ${"a".repeat(53)}…`);
    expect([...first].length).toBe(MAX_GROUP_TITLE_CHARS);
    const second = groupTitle(app, [first]);
    expect(second).toBe(`QBF - ${"a".repeat(49)}… (2)`);
    expect([...second].length).toBe(MAX_GROUP_TITLE_CHARS);
  });
});
