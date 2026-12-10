import { PAIRING_CODE_DIGITS } from "@quickbrownfox/protocol";
import { randomInt } from "node:crypto";

export const CODE_TTL_MS = 5 * 60_000;
export const MAX_WRONG_CODES = 5;

export type CodeCheck = "ok" | "wrong" | "expired" | "none" | "too-many";

/**
 * The Daemon's Pairing code: one at a time, made when an App first needs a
 * paired link, good for a few minutes and a few wrong guesses.
 */
export class PairingCodes {
  private code: { value: string; expiresAt: number; wrong: number } | undefined;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs = CODE_TTL_MS,
    private readonly maxWrong = MAX_WRONG_CODES,
  ) {}

  /** The code waiting to be typed, made now if there is none. */
  current(): { code: string; expiresAt: number } {
    if (!this.code || this.now() >= this.code.expiresAt) {
      const value = String(randomInt(0, 10 ** PAIRING_CODE_DIGITS)).padStart(PAIRING_CODE_DIGITS, "0");
      this.code = { value, expiresAt: this.now() + this.ttlMs, wrong: 0 };
    }
    return { code: this.code.value, expiresAt: this.code.expiresAt };
  }

  /** Check a code the user typed. A right code is used up. */
  check(typed: string): CodeCheck {
    const code = this.code;
    if (!code) return "none";
    if (this.now() >= code.expiresAt) {
      this.code = undefined;
      return "expired";
    }
    if (typed.trim() === code.value) {
      this.code = undefined;
      return "ok";
    }
    if (++code.wrong >= this.maxWrong) {
      this.code = undefined;
      return "too-many";
    }
    return "wrong";
  }

  /** Forget the code, e.g. once the link is paired. */
  clear(): void {
    this.code = undefined;
  }
}
