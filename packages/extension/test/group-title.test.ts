import { describe, expect, it } from "vitest";
import { groupTitle } from "../src/group-title.ts";

describe("groupTitle", () => {
  it("is the App's name when no group has it", () => {
    expect(groupTitle("Claude Code", [])).toBe("Claude Code");
    expect(groupTitle("Claude Code", ["Claude Desktop", "Work"])).toBe("Claude Code");
  });

  it("numbers the group of a second Session of the same App", () => {
    expect(groupTitle("Claude Code", ["Claude Code"])).toBe("Claude Code (2)");
    expect(groupTitle("Claude Code", ["Claude Code", "Claude Code (2)"])).toBe("Claude Code (3)");
  });

  it("takes the lowest free number", () => {
    expect(groupTitle("Claude Code", ["Claude Code", "Claude Code (3)"])).toBe("Claude Code (2)");
    expect(groupTitle("Claude Code", ["Claude Code (2)"])).toBe("Claude Code");
  });
});
