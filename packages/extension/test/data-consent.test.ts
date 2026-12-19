import { ErrorCodes } from "@quickbrownfox/protocol";
import { beforeEach, expect, it, vi } from "vitest";
import { withDataConsent } from "../src/data-consent.ts";

let given: boolean;
beforeEach(() => {
  given = true;
  (globalThis as { browser?: unknown }).browser = { permissions: { contains: async () => given } };
});

const refused = { code: ErrorCodes.noConsent };

it("runs a call only once the user agrees to share data", async () => {
  const handler = vi.fn(() => "page text");
  const call = withDataConsent(handler);

  given = false;
  await expect(call({})).rejects.toMatchObject(refused);
  expect(handler).not.toHaveBeenCalled();

  given = true;
  expect(await call({})).toBe("page text");
});

it("lets neither a result nor an error out if the user takes it back while the call runs", async () => {
  const takenBack = (end: () => unknown) => withDataConsent(() => ((given = false), end()));

  await expect(takenBack(() => "page text")({})).rejects.toMatchObject(refused);
  given = true;
  await expect(
    takenBack(() => {
      throw new Error("page text");
    })({}),
  ).rejects.toMatchObject(refused);
});

it("refuses if Firefox can't say", async () => {
  (globalThis as { browser?: unknown }).browser = { permissions: { contains: () => Promise.reject(new Error("broken")) } };
  const handler = vi.fn();

  await expect(withDataConsent(handler)({})).rejects.toThrow("broken");
  expect(handler).not.toHaveBeenCalled();
});
