import { describe, expect, it } from "vitest";
import { describeTarget, isTarget, type Target } from "../src/index.ts";

describe("describeTarget", () => {
  it.each<[Target, string]>([
    [{ kind: "ref", ref: "e12", document: "d" }, "e12"],
    [{ kind: "role", role: "button" }, "getByRole('button')"],
    [{ kind: "role", role: "button", name: "Go" }, "getByRole('button', {name: 'Go'})"],
    [{ kind: "role", role: "button", name: "Go", exact: true }, "getByRole('button', {name: 'Go', exact: true})"],
    [{ kind: "label", text: "Email" }, "getByLabel('Email')"],
    [{ kind: "text", text: "it's", exact: true }, "getByText('it\\'s', {exact: true})"],
    [{ kind: "placeholder", text: "Search" }, "getByPlaceholder('Search')"],
    [{ kind: "css", selector: "form > button" }, "form > button"],
  ])("%j is written %s", (target, text) => {
    expect(describeTarget(target)).toBe(text);
  });
});

describe("isTarget", () => {
  it.each<unknown>([
    { kind: "ref", ref: "e1" },
    { kind: "role", role: "button" },
    { kind: "role", role: "button", name: "Go", exact: true },
    { kind: "label", text: "Email" },
    { kind: "text", text: "Sign in", exact: false },
    { kind: "placeholder", text: "Search" },
    { kind: "css", selector: "#main" },
  ])("accepts %j", (target) => {
    expect(isTarget(target)).toBe(true);
  });

  it.each<unknown>([
    null,
    "e1",
    { kind: "ref", ref: "x" },
    { kind: "role" },
    { kind: "role", role: "button", name: 3 },
    { kind: "label", text: "" },
    { kind: "text", text: "a", exact: "yes" },
    { kind: "css", selector: "" },
    { kind: "xpath", selector: "//a" },
  ])("refuses %j", (target) => {
    expect(isTarget(target)).toBe(false);
  });
});
