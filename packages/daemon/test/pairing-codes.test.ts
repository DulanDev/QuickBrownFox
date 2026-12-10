import { describe, expect, it } from "vitest";
import { CODE_TTL_MS, MAX_WRONG_CODES, PairingCodes } from "../src/pairing-codes.ts";

function makeCodes() {
  let now = 1_000_000;
  const clock = { advance: (ms: number) => (now += ms) };
  return { codes: new PairingCodes(() => now), clock };
}

const other = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

describe("PairingCodes", () => {
  it("makes a 6-digit code and keeps it while it is valid", () => {
    const { codes, clock } = makeCodes();
    const { code } = codes.current();
    expect(code).toMatch(/^\d{6}$/);
    clock.advance(CODE_TTL_MS - 1);
    expect(codes.current().code).toBe(code);
  });

  it("accepts the right code once", () => {
    const { codes } = makeCodes();
    const { code } = codes.current();
    expect(codes.check(code)).toBe("ok");
    expect(codes.check(code)).toBe("none");
  });

  it("rejects a wrong code and still accepts the right one after it", () => {
    const { codes } = makeCodes();
    const { code } = codes.current();
    expect(codes.check(other(code))).toBe("wrong");
    expect(codes.check(code)).toBe("ok");
  });

  it("expires a code after five minutes", () => {
    const { codes, clock } = makeCodes();
    const { code } = codes.current();
    clock.advance(CODE_TTL_MS);
    expect(codes.check(code)).toBe("expired");
    expect(codes.check(code)).toBe("none");
  });

  it("makes a new code once the old one has expired", () => {
    const { codes, clock } = makeCodes();
    const first = codes.current();
    clock.advance(CODE_TTL_MS);
    const second = codes.current();
    expect(second.expiresAt).toBeGreaterThan(first.expiresAt);
    expect(codes.check(second.code)).toBe("ok");
  });

  it("drops the code after too many wrong guesses", () => {
    const { codes } = makeCodes();
    const { code } = codes.current();
    for (let i = 1; i < MAX_WRONG_CODES; i++) expect(codes.check(other(code))).toBe("wrong");
    expect(codes.check(other(code))).toBe("too-many");
    expect(codes.check(code)).toBe("none");
  });

  it("has no code to check before one was made", () => {
    const { codes } = makeCodes();
    expect(codes.check("123456")).toBe("none");
  });
});
