import { describe, expect, it } from "vitest";
import { redactUrl } from "../src/redaction.ts";

describe("redactUrl", () => {
  it.each([
    ["a token in the query", "https://a.test/in?access_token=abc.def&x=1", "https://a.test/in?access_token=[redacted]&x=1"],
    ["a sign-in code", "https://a.test/cb?state=1&code=4/0Ab", "https://a.test/cb?state=1&code=[redacted]"],
    ["a token in the fragment, where an implicit sign-in puts it", "https://a.test/cb#access_token=abc&type=x", "https://a.test/cb#access_token=[redacted]&type=x"],
    ["an Azure signed URL", "https://a.test/f.pdf?sv=2024&sig=a%2Fb%3D#page=2", "https://a.test/f.pdf?sv=2024&sig=[redacted]#page=2"],
    ["an Amazon signed URL", "https://a.test/f?X-Amz-Date=1&X-Amz-Signature=0a1b", "https://a.test/f?X-Amz-Date=1&X-Amz-Signature=[redacted]"],
    ["a Google signed URL", "https://a.test/f?X-Goog-Signature=0a1b", "https://a.test/f?X-Goog-Signature=[redacted]"],
    ["a CloudFront signed URL", "https://a.test/f?Expires=1&Signature=x~y_&Key-Pair-Id=K", "https://a.test/f?Expires=1&Signature=[redacted]&Key-Pair-Id=K"],
    ["any case, and each time", "https://a.test/?SIG=1&sig=2", "https://a.test/?SIG=[redacted]&sig=[redacted]"],
    ["a value that holds a ?", "https://a.test/?code=a?b&c=1", "https://a.test/?code=[redacted]&c=1"],
    ["a secret in a URL another parameter holds", "https://a.test/?next=https://b.test/?code=x", "https://a.test/?next=https://b.test/?code=[redacted]"],
    ["a secret in a URL that text quotes", "see https://a.test/?code=x in full", "see https://a.test/?code=[redacted] in full"],
  ])("hides %s", (_, url, redacted) => {
    expect(redactUrl(url)).toBe(redacted);
  });

  it.each([
    "https://a.test/jobs/101?id=7&sort=date#apply",
    "https://a.test/?country_code=DE&postcode=10115&codec=av1&design=1",
    "https://a.test/code=1/sig=2",
    "https://a.test/?code=&sig",
  ])("leaves %s as it is", (url) => {
    expect(redactUrl(url)).toBe(url);
  });
});
