import { describe, expect, it } from "vitest";
import { failureMessage, fromPage, resultOf } from "../src/downloads.ts";

const page = { url: "https://shop.example/orders/12?x=1", incognito: false };

describe("fromPage: which new download a click on a page set off", () => {
  it("takes a download whose referrer is the page, or the page's origin as a cross-origin referrer is cut to", () => {
    expect(fromPage({ referrer: page.url, incognito: false }, page)).toBe(true);
    expect(fromPage({ referrer: "https://shop.example/", incognito: false }, page)).toBe(true);
  });

  it("takes a download with no referrer, as a noreferrer link starts", () => {
    expect(fromPage({ incognito: false }, page)).toBe(true);
    expect(fromPage({ referrer: "", incognito: false }, page)).toBe(true);
  });

  it("leaves a download from another page's origin, an extension's, or one in the other kind of window", () => {
    expect(fromPage({ referrer: "https://other.example/", incognito: false }, page)).toBe(false);
    expect(fromPage({ referrer: "http://shop.example/", incognito: false }, page)).toBe(false);
    expect(fromPage({ referrer: page.url, incognito: false, byExtensionId: "someone@example" }, page)).toBe(false);
    expect(fromPage({ referrer: page.url, incognito: true }, page)).toBe(false);
  });
});

describe("failureMessage", () => {
  it("says why a download failed, in words, with Firefox's reason", () => {
    expect(failureMessage({ url: "https://a.example/x", error: "SERVER_BAD_CONTENT" })).toBe(
      "the download of https://a.example/x failed: the server has no such file (SERVER_BAD_CONTENT).",
    );
    expect(failureMessage({ url: "https://a.example/x", error: "FILE_NO_SPACE" })).toContain("the disk is full (FILE_NO_SPACE)");
  });

  it("says when the user cancelled it", () => {
    expect(failureMessage({ url: "https://a.example/x", error: "USER_CANCELED" })).toBe(
      "the download of https://a.example/x was cancelled by the user (USER_CANCELED).",
    );
  });

  it("gives an unknown reason as it is", () => {
    expect(failureMessage({ url: "https://a.example/x", error: "SOMETHING_NEW" })).toBe("the download of https://a.example/x failed (SOMETHING_NEW).");
    expect(failureMessage({ url: "https://a.example/x" })).toBe("the download of https://a.example/x failed.");
  });
});

describe("resultOf", () => {
  it("reports the URL, path, size and type", () => {
    expect(resultOf({ url: "https://a.example/r.csv", filename: "/d/r.csv", fileSize: 12, bytesReceived: 12, mime: "text/csv" })).toEqual({
      url: "https://a.example/r.csv",
      path: "/d/r.csv",
      bytes: 12,
      mime: "text/csv",
    });
  });

  it("takes the bytes received when Firefox does not know the file's size, and leaves out an unknown type", () => {
    expect(resultOf({ url: "https://a.example/r", filename: "/d/r", fileSize: -1, bytesReceived: 7, mime: "" })).toEqual({
      url: "https://a.example/r",
      path: "/d/r",
      bytes: 7,
    });
  });
});
