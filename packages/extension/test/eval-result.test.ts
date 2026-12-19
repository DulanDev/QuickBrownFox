import { describe, expect, it } from "vitest";
import { describeEvalResult } from "../src/eval-result.ts";

const MAX = 1_000;
const result = (value: unknown, max = MAX) => describeEvalResult(value, max);

describe("describeEvalResult", () => {
  it("gives what JSON holds as compact JSON", () => {
    expect(result("Fixture page")).toEqual({ json: '"Fixture page"' });
    expect(result(42)).toEqual({ json: "42" });
    expect(result(null)).toEqual({ json: "null" });
    expect(result(true)).toEqual({ json: "true" });
    expect(result({ a: [1, "two", { b: null }] })).toEqual({ json: '{"a":[1,"two",{"b":null}]}' });
    expect(result(new Date(Date.UTC(2026, 11, 14)))).toEqual({ json: '"2026-12-14T00:00:00.000Z"' });
  });

  it("describes what JSON can't hold, rather than lose it", () => {
    expect(result(undefined)).toEqual({ described: "undefined" });
    expect(result(Number.NaN)).toEqual({ described: "NaN" });
    expect(result(-Infinity)).toEqual({ described: "-Infinity" });
    expect(result(12n)).toEqual({ described: "a BigInt, 12n" });
    expect(result(Symbol("tag"))).toEqual({ described: "a symbol, Symbol(tag)" });
    expect(result(function save() {})).toEqual({ described: "a function, save" });
    expect(result(() => 1)).toEqual({ described: "a function" });
    expect(result(new Error("nope"))).toEqual({ described: "an error, Error: nope" });
    expect(result(new Map([[1, 2]]))).toEqual({ described: "a Map with 1 entry" });
    expect(result(new Set([1, 2]))).toEqual({ described: "a Set with 2 entries" });
  });

  it("describes an object that refers to itself", () => {
    const loop: Record<string, unknown> = { name: "loop" };
    loop.self = loop;
    expect(result(loop)).toMatchObject({ described: expect.stringMatching(/^an object JSON can't hold: /) });
  });

  it("describes a page's nodes, not their empty JSON", () => {
    const element = { nodeType: 1, nodeName: "BUTTON", localName: "button", id: "save", getAttribute: () => null };
    expect(result(element)).toEqual({ described: 'an element, <button id="save">' });
    expect(result({ nodeType: 3, nodeName: "#text" })).toEqual({ described: "a #text node" });
    expect(result({ nodeType: 9, nodeName: "#document" })).toEqual({ described: "the document" });
    const page: Record<string, unknown> = {};
    page.window = page;
    expect(result(page)).toEqual({ described: "the window" });
  });

  it("describes an object whose toJSON throws", () => {
    expect(result({ toJSON: () => { throw new Error("no"); } })).toEqual({ described: "an object JSON can't hold: no" });
  });

  it("cuts a long result, and says how long it was", () => {
    expect(result("a".repeat(30), 10)).toEqual({ json: `"${"a".repeat(9)}`, cutFrom: 32 });
    expect(result(`${"a".repeat(8)}😀`, 10)).toEqual({ json: `"${"a".repeat(8)}`, cutFrom: 12 });
  });
});
