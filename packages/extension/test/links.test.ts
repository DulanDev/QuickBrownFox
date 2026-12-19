import type { Link } from "@quickbrownfox/protocol";
import { describe, expect, it } from "vitest";
import { capLinks, linksPart } from "../src/links.ts";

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
});

describe("linksPart", () => {
  const ads = [1, 2, 3].map((i) => link(`Ad ${i}`, `https://a.test/0${i}`));

  it("gives the links from the offset on that fit, and how many there are in all", () => {
    expect(linksPart({ links: ads, leftOut: 4 }, 1, 49)).toEqual({ offset: 1, links: ads.slice(1), total: 3, leftOut: 4 });
    expect(linksPart({ links: ads, leftOut: 0 }, 0, 49)).toEqual({ offset: 0, links: ads.slice(0, 2), total: 3, leftOut: 0 });
    expect(linksPart({ links: ads, leftOut: 0 }, 9, 49)).toEqual({ offset: 3, links: [], total: 3, leftOut: 0 });
  });

  it("redacts the secrets in URLs, and in names that are URLs", () => {
    const part = linksPart({ links: [link("https://a.test/?code=1", "https://a.test/?code=1")], leftOut: 0 }, 0, 100);
    expect(part.links).toEqual([link("https://a.test/?code=[redacted]", "https://a.test/?code=[redacted]")]);
  });

  it.each([
    ["quotes", `https://a.test/${"'".repeat(7_000)}`],
    ["many secrets", `https://a.test/?${"code=1&".repeat(1_400)}`],
  ])("leaves out a URL too long once written, so that reading on always gets past it: %s", (_, url) => {
    const part = linksPart({ links: [ads[0]!, link("Long", url), ads[1]!], leftOut: 1 }, 1, 20_000);
    expect(part).toEqual({ offset: 1, links: [ads[1]], total: 2, leftOut: 2 });
  });
});
