import { describe, expect, it } from "vitest";
import { appNameFromHeader, encodeAppName } from "../src/app-header.ts";

describe("appNameFromHeader", () => {
  it("reads back the name a forwarder encoded, whatever its characters", () => {
    for (const name of ["Claude Code", "Zed — Agent", "クロード", "a/b?c=d%e", "🦊 Fox"]) {
      expect(appNameFromHeader(encodeAppName(name))).toBe(name);
    }
  });

  it("falls back to 'unknown app' when no name was sent", () => {
    expect(appNameFromHeader(undefined)).toBe("unknown app");
    expect(appNameFromHeader(encodeAppName("  \n "))).toBe("unknown app");
  });

  it("keeps the name on one line and caps it at 60 characters", () => {
    expect(appNameFromHeader(encodeAppName("Claude\n  Code "))).toBe("Claude Code");
    const long = appNameFromHeader(encodeAppName("x".repeat(500)));
    expect(long).toBe(`${"x".repeat(59)}…`);
  });

  it("counts characters, not UTF-16 units, when capping", () => {
    expect(appNameFromHeader(encodeAppName("🦊".repeat(60)))).toBe("🦊".repeat(60));
    expect([...appNameFromHeader(encodeAppName("🦊".repeat(61)))]).toHaveLength(60);
  });

  it("keeps a name that is not URI-encoded as it is", () => {
    expect(appNameFromHeader("100% App")).toBe("100% App");
  });
});
