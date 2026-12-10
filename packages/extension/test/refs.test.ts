import { describe, expect, it } from "vitest";
import { RefRegistry } from "../src/snapshot/refs.ts";

describe("RefRegistry", () => {
  it("names elements e1, e2, … in order of first sight", () => {
    const refs = new RefRegistry<object>();
    expect([refs.refFor({}), refs.refFor({}), refs.refFor({})]).toEqual(["e1", "e2", "e3"]);
  });

  it("gives the same element the same Ref every time", () => {
    const refs = new RefRegistry<object>();
    const a = {};
    const b = {};
    expect(refs.refFor(a)).toBe("e1");
    expect(refs.refFor(b)).toBe("e2");
    expect(refs.refFor(a)).toBe("e1");
    expect(refs.refFor({})).toBe("e3");
  });

  it("finds the element a Ref names, and nothing for a Ref it never gave", () => {
    const refs = new RefRegistry<object>();
    const a = {};
    refs.refFor(a);
    expect(refs.elementFor("e1")).toBe(a);
    expect(refs.elementFor("e2")).toBeUndefined();
    expect(refs.elementFor("x")).toBeUndefined();
  });
});
