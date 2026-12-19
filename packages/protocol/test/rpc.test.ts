import { describe, expect, it, vi } from "vitest";
import { DAEMON_METHOD_TIMEOUTS, DaemonMethods, MAX_CALL_MS, METHOD_TIMEOUTS, RpcError, RpcPeer, type RpcHandlers } from "../src/index.ts";

/** Two peers joined by an in-memory link, as a WebSocket would join them. */
function link(
  aHandlers: RpcHandlers = {},
  bHandlers: RpcHandlers = {},
  options: ConstructorParameters<typeof RpcPeer>[2] = {},
) {
  let a!: RpcPeer;
  let b!: RpcPeer;
  a = new RpcPeer((m) => queueMicrotask(() => b.receive(m)), aHandlers, options);
  b = new RpcPeer((m) => queueMicrotask(() => a.receive(m)), bHandlers, options);
  return { a, b };
}

describe("RpcPeer", () => {
  it("answers a call with the result of the other side's handler", async () => {
    const { a } = link({}, { add: ({ x, y }: { x: number; y: number }) => x + y });
    await expect(a.call("add", { x: 2, y: 3 })).resolves.toBe(5);
  });

  it("matches each reply to its own call when replies arrive out of order", async () => {
    const { a } = link(
      {},
      {
        wait: async ({ ms, tag }: { ms: number; tag: string }) => {
          await new Promise((r) => setTimeout(r, ms));
          return tag;
        },
      },
    );
    const slow = a.call("wait", { ms: 30, tag: "slow" });
    const fast = a.call("wait", { ms: 1, tag: "fast" });
    await expect(Promise.all([slow, fast])).resolves.toEqual(["slow", "fast"]);
  });

  it("rejects with the error code and message the handler threw", async () => {
    const { a } = link(
      {},
      {
        fail: () => {
          throw new RpcError("NO_CONSENT", "ask the user to allow example.com");
        },
      },
    );
    await expect(a.call("fail", {})).rejects.toMatchObject({
      code: "NO_CONSENT",
      message: "ask the user to allow example.com",
    });
  });

  it("carries an error's data across, when the handler gave some", async () => {
    const { a } = link(
      {},
      {
        fail: () => {
          throw new RpcError("AMBIGUOUS", "several match", { document: "d1" });
        },
      },
    );
    await expect(a.call("fail", {})).rejects.toMatchObject({ code: "AMBIGUOUS", data: { document: "d1" } });
  });

  it("rejects with UNKNOWN_METHOD when the other side has no handler", async () => {
    const { a } = link();
    await expect(a.call("nope", {})).rejects.toMatchObject({ code: "UNKNOWN_METHOD" });
  });

  it("rejects with TIMEOUT after the method's own timeout", async () => {
    vi.useFakeTimers();
    try {
      const { a } = link({}, { hang: () => new Promise(() => {}) }, {
        timeouts: { hang: 1_000 },
      });
      const result = a.call("hang", {});
      const settled = vi.fn();
      result.catch(settled);
      await vi.advanceTimersByTimeAsync(999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).rejects.toMatchObject({ code: "TIMEOUT" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the default timeout of 30 s for methods without their own", async () => {
    vi.useFakeTimers();
    try {
      const { a } = link({}, { hang: () => new Promise(() => {}) });
      const result = a.call("hang", {});
      const settled = vi.fn();
      result.catch(settled);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).rejects.toMatchObject({ code: "TIMEOUT" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the forwarder wait as long as the Daemon may run a browser call", async () => {
    const longestStep = Math.max(...Object.values(METHOD_TIMEOUTS));
    expect(DAEMON_METHOD_TIMEOUTS[DaemonMethods.callTool]).toBeGreaterThan(MAX_CALL_MS + longestStep);
  });

  it("lets the forwarder wait past 30 s for a long browser call", async () => {
    vi.useFakeTimers();
    try {
      const { a } = link(
        {},
        {
          [DaemonMethods.callTool]: () => new Promise((r) => setTimeout(() => r("done"), 90_000)),
          [DaemonMethods.listTools]: () => new Promise(() => {}),
        },
        { timeouts: DAEMON_METHOD_TIMEOUTS },
      );
      const result = a.call(DaemonMethods.callTool, {});
      await vi.advanceTimersByTimeAsync(90_000);
      await expect(result).resolves.toBe("done");
      // Listing tools still has the default limit.
      const listing = a.call(DaemonMethods.listTools, {});
      listing.catch(() => {});
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(listing).rejects.toMatchObject({ code: "TIMEOUT" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails every pending call when the link closes", async () => {
    const { a } = link({}, { hang: () => new Promise(() => {}) });
    const pending = a.call("hang", {});
    a.close("NOT_CONNECTED", "extension disconnected");
    await expect(pending).rejects.toMatchObject({
      code: "NOT_CONNECTED",
      message: "extension disconnected",
    });
  });

  it("ignores messages that are not RPC messages", () => {
    const { a } = link();
    expect(() => a.receive("garbage")).not.toThrow();
    expect(() => a.receive({ id: 99, result: 1 })).not.toThrow();
  });
});
