import type { Link } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { capLinks } from "../src/links.ts";

const link = (text: string, url: string): Link => ({ text, url });

describe("capLinks", () => {
  // Each line is 24 characters: "Ad 1 — https://a.test/01".
  const ads = [link("Ad 1", "https://a.test/01"), link("Ad 2", "https://a.test/02"), link("Ad 3", "https://a.test/03")];

  it("keeps the links whose lines fit, whole, counting the line breaks between them", () => {
    expect(capLinks(ads, 74)).toEqual(ads);
    expect(capLinks(ads, 73)).toEqual(ads.slice(0, 2));
    expect(capLinks(ads, 49)).toEqual(ads.slice(0, 2));
    expect(capLinks(ads, 48)).toEqual(ads.slice(0, 1));
    expect(capLinks([], 10)).toEqual([]);
  });

  it("cuts the text of a link too long for the cap by itself, never its URL", () => {
    const long = link("x".repeat(100), "https://a.test/04");

    expect(capLinks([long, ...ads], 30)).toEqual([link(`${"x".repeat(9)}…`, "https://a.test/04")]);
  });

  it("gives the first link even when its URL alone is past the cap, so that a list never stops before it", () => {
    const long = link("Ad", `https://a.test/${"x".repeat(100)}`);

    expect(capLinks([long, ...ads], 50)).toEqual([link("…", long.url)]);
  });
});
