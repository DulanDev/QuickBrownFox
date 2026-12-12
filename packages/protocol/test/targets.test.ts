import { describe, expect, it } from "vitest";
import { isRef, isTarget } from "../src/methods.ts";

describe("isRef", () => {
  it.each(["e1", "e12", "f1e3", "f12e40"])("takes %s", (word) => {
    expect(isRef(word)).toBe(true);
  });

  it.each(["e0", "e01", "f0e1", "f1", "fe1", "f1f2e3", "f1e0", "F1e2", "button", ""])("refuses %s", (word) => {
    expect(isRef(word)).toBe(false);
  });

  it("takes a target whose Ref is in a frame", () => {
    expect(isTarget({ kind: "ref", ref: "f2e7", document: "abc" })).toBe(true);
    expect(isTarget({ kind: "ref", ref: "f2" })).toBe(false);
  });
});
