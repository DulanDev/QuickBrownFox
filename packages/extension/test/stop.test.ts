import { beforeEach, describe, expect, it, vi } from "vitest";
import { Stop } from "../src/stop.ts";
import { fakeStorage, type FakeStorage } from "./fake-storage.ts";

let storage: FakeStorage;
let onChange: ReturnType<typeof vi.fn<(stopped: boolean) => void>>;
let onSaved: ReturnType<typeof vi.fn<(stopped: boolean) => void>>;
const startStop = () => new Stop(onChange, onSaved);

beforeEach(() => {
  storage = fakeStorage();
  onChange = vi.fn<(stopped: boolean) => void>();
  onSaved = vi.fn<(stopped: boolean) => void>();
});

describe("Stop", () => {
  it("takes effect at once, but is announced as saved only when storage keeps it", async () => {
    const stop = startStop();
    const release = storage.holdWrites();

    const pressed = stop.stop();
    expect(await stop.isStopped()).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(onSaved).not.toHaveBeenCalled();

    release();
    await pressed;
    expect(storage.stored).toEqual({ stopped: true });
    expect(onSaved.mock.calls).toEqual([[true]]);
  });

  it("is announced even when it can't be saved: it holds until Firefox closes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const stop = startStop();
    storage.failWrites();
    await stop.stop();
    expect(await stop.isStopped()).toBe(true);
    expect(onSaved.mock.calls).toEqual([[true]]);
  });

  it("refuses the first call after a restart, however late the stored state is read", async () => {
    storage.stored.stopped = true;
    const release = storage.holdReads();
    const handler = vi.fn(async () => "done");
    const call = startStop().guarded(handler)({});
    release();
    await expect(call).rejects.toThrow(/Stopped by the user/);
    expect(handler).not.toHaveBeenCalled();
    expect(onSaved.mock.calls).toEqual([[true]]);
  });

  it("holds when the stored state can't be read, until Resume", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    storage.failReads();
    const stop = startStop();
    const call = stop.guarded(async () => "done");
    await expect(call({})).rejects.toThrow(/Stopped by the user/);
    expect(onChange).toHaveBeenLastCalledWith(true);

    await stop.resume();
    expect(await call({})).toBe("done");
  });
});
