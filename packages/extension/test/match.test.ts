import { describe, expect, it } from "vitest";
import { textMatches } from "../src/snapshot/match.ts";

describe("textMatches", () => {
  it("matches a case-insensitive substring by default", () => {
    expect(textMatches("Create account", "create")).toBe(true);
    expect(textMatches("Create account", "ACCOUNT")).toBe(true);
    expect(textMatches("Create account", "delete")).toBe(false);
  });

  it("treats any run of white space as one space, and ignores it at the ends", () => {
    expect(textMatches("  Create \n\t account ", "create account")).toBe(true);
    expect(textMatches("Create account", "  create   account ", true)).toBe(false);
    expect(textMatches("  Create \n account ", "Create account", true)).toBe(true);
  });

  it("matches the whole text, case included, when exact", () => {
    expect(textMatches("Create account", "Create account", true)).toBe(true);
    expect(textMatches("Create account", "create account", true)).toBe(false);
    expect(textMatches("Create account", "Create", true)).toBe(false);
  });
});
