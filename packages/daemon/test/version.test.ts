import { describe, expect, it } from "vitest";
import { isNewer } from "../src/version.ts";

describe("isNewer", () => {
  it.each([
    ["0.2.0", "0.1.0"],
    ["0.1.10", "0.1.9"],
    ["1.0.0", "0.9.9"],
    ["0.2.0", "0.2.0-beta.1"],
  ])("%s is newer than %s, and not the other way round", (a, b) => {
    expect(isNewer(a, b)).toBe(true);
    expect(isNewer(b, a)).toBe(false);
  });

  it("is false for the same version, and for one it can't read", () => {
    expect(isNewer("0.1.0", "0.1.0")).toBe(false);
    expect(isNewer("0.2.0", "soon")).toBe(false);
    expect(isNewer("soon", "0.1.0")).toBe(false);
  });
});
