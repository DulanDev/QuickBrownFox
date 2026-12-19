import { describe, expect, it } from "vitest";
import { FrameNumbers, RefRegistry } from "../src/snapshot/refs.ts";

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
});

describe("RefRegistry lookup", () => {
  it("finds the element a Ref was given to", () => {
    const refs = new RefRegistry<object>();
    const a = {};
    const b = {};
    refs.refFor(a);
    refs.refFor(b);
    expect(refs.lookup("e2")).toEqual({ element: b });
    expect(refs.lookup("e1")).toEqual({ element: a });
  });

  it("calls a Ref it never gave out unknown", () => {
    const refs = new RefRegistry<object>();
    refs.refFor({});
    expect(refs.lookup("e2")).toBe("unknown");
    expect(refs.lookup("e999")).toBe("unknown");
    expect(refs.lookup("button")).toBe("unknown");
  });

  it("calls a Ref gone once its element is collected, and never gives its name to another element", () => {
    const refs = new RefRegistry<object>((target) => ({ deref: () => (collected.has(target) ? undefined : target) }));
    const collected = new Set<object>();
    const a = {};
    refs.refFor(a);
    collected.add(a);
    expect(refs.lookup("e1")).toBe("gone");
    expect(refs.refFor({})).toBe("e2");
  });

  it("has an id of its own, so Refs from another document can be told apart", () => {
    expect(new RefRegistry().document).not.toBe(new RefRegistry().document);
    expect(new RefRegistry().document).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("FrameNumbers", () => {
  it("numbers frames f1, f2, … by frame id, the same frame keeping its number", () => {
    const frames = new FrameNumbers();
    expect([frames.numberFor(40), frames.numberFor(7), frames.numberFor(40)]).toEqual(["f1", "f2", "f1"]);
    expect(frames.frameId("f2")).toBe(7);
    expect(frames.frameId("f3")).toBeUndefined();
  });
});
