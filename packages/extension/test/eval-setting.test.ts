import { expect, it, vi } from "vitest";
import { EvalSetting } from "../src/eval-setting.ts";
import { fakeStorage } from "./fake-storage.ts";

it("turns eval off at once, but announces it only when storage keeps it", async () => {
  const storage = fakeStorage();
  storage.stored.evalOn = true;
  const onSaved = vi.fn<(on: boolean) => void>();
  const setting = new EvalSetting(onSaved);
  expect(await setting.isOn()).toBe(true);
  const release = storage.holdWrites();

  const turnedOff = setting.set(false);
  await Promise.resolve();
  expect(await setting.isOn()).toBe(false);
  expect(onSaved).not.toHaveBeenCalled();

  release();
  await turnedOff;
  expect(storage.stored).toEqual({ evalOn: false });
  expect(onSaved.mock.calls).toEqual([[false]]);
});
