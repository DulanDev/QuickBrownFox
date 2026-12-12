import { describe, expect, it } from "vitest";
import {
  effectiveUrl,
  frameChain,
  nestFrames,
  nestFrameSnapshots,
  snapshotFrames,
  splitRef,
  type FrameIO,
  type FrameSnapshot,
} from "../src/frames.ts";
import { decide, type PolicyState } from "../src/policy.ts";

describe("splitRef", () => {
  it("splits a frame's Ref into its frame and the Ref in that frame", () => {
    expect(splitRef("f2e13")).toEqual({ frame: "f2", ref: "e13" });
  });

  it("leaves a top-frame Ref as it is", () => {
    expect(splitRef("e4")).toEqual({ ref: "e4" });
  });
});

describe("nestFrames", () => {
  const page: FrameSnapshot = {
    text: ['- button "Top" [ref=e1]', '- form "Pay":', '  - iframe "Payment"', "- iframe"].join("\n"),
    document: "top",
    slots: [
      { line: 2, indent: "  ", frameId: 5 },
      { line: 3, indent: "", frameId: 6 },
    ],
  };

  it("puts each frame's Snapshot under its iframe line, indented one level deeper", () => {
    const text = nestFrames(page, ['- textbox "Card" [ref=f1e1]\n- group:\n  - button "Pay" [ref=f1e2]', "- text: Ad"]);

    expect(text).toBe(
      [
        '- button "Top" [ref=e1]',
        '- form "Pay":',
        '  - iframe "Payment":',
        '    - textbox "Card" [ref=f1e1]',
        "    - group:",
        '      - button "Pay" [ref=f1e2]',
        "- iframe:",
        "  - text: Ad",
      ].join("\n"),
    );
  });

  it("leaves a frame with nothing to show, or not read, as its line alone", () => {
    expect(nestFrames(page, ["", undefined])).toBe(page.text);
  });

  it("puts a refused frame's mark at the end of its line", () => {
    expect(nestFrames(page, [{ mark: "[no consent for ads.example]" }, undefined]).split("\n")[2]).toBe(
      '  - iframe "Payment" [no consent for ads.example]',
    );
  });
});

describe("effectiveUrl", () => {
  const frames = new Map([
    [0, { url: "https://shop.example/", parentFrameId: -1 }],
    [3, { url: "about:blank", parentFrameId: 0 }],
    [4, { url: "about:srcdoc", parentFrameId: 3 }],
    [5, { url: "https://www.shop.example/pay", parentFrameId: 0 }],
  ]);

  it("is a frame's own URL when it has one", () => {
    expect(effectiveUrl(frames, 5)).toBe("https://www.shop.example/pay");
  });

  it("is its parent's for an about:blank or about:srcdoc frame, which the parent made", () => {
    expect(effectiveUrl(frames, 3)).toBe("https://shop.example/");
    expect(effectiveUrl(frames, 4)).toBe("https://shop.example/");
  });

  it("is undefined for a frame that is not there", () => {
    expect(effectiveUrl(frames, 9)).toBeUndefined();
  });
});

describe("frameChain", () => {
  const frames = new Map([
    [0, { url: "https://shop.example/", parentFrameId: -1 }],
    [5, { url: "https://ads.example/", parentFrameId: 0 }],
    [6, { url: "https://shop.example/inner", parentFrameId: 5 }],
    [7, { url: "about:blank", parentFrameId: 5 }],
  ]);

  it("is the frame's own content URL, then each enclosing frame's, without the top frame", () => {
    expect(frameChain(frames, 6)).toEqual(["https://shop.example/inner", "https://ads.example/"]);
    expect(frameChain(frames, 7)).toEqual(["https://ads.example/", "https://ads.example/"]);
    expect(frameChain(frames, 5)).toEqual(["https://ads.example/"]);
  });

  it("is undefined when a frame on the way is not there", () => {
    expect(frameChain(frames, 9)).toBeUndefined();
    expect(frameChain(new Map([[6, { url: "https://a.example/", parentFrameId: 5 }]]), 6)).toBeUndefined();
  });
});

describe("snapshotFrames", () => {
  const TOP = "https://shop.example/";
  /**
   * A page in frames: the top frame (0) has a same-Site iframe (5) with one
   * nested in it (7), a cross-Site iframe (6), and an iframe that is not ready (8).
   */
  function page(
    state: PolicyState = { grants: [{ site: "shop.example", level: "read" }], blocked: [] },
  ): { io: FrameIO; calls: { frameId: number; prefix: string; depth?: number }[]; asked: string[] } {
    const snapshots: Record<number, FrameSnapshot> = {
      0: {
        text: ['- button "Top" [ref=e1]', '- iframe "Pay"', '- iframe "Ad"', '- iframe "Late"'].join("\n"),
        document: "doc-top",
        slots: [
          { line: 1, indent: "", frameId: 5, depth: 3 },
          { line: 2, indent: "", frameId: 6, depth: 3 },
          { line: 3, indent: "", frameId: 8, depth: 3 },
        ],
      },
      5: {
        text: ['- textbox "Card" [ref=f1e1]', '- iframe "Inner"'].join("\n"),
        document: "doc-pay",
        slots: [{ line: 1, indent: "", frameId: 7, depth: 2 }],
      },
      6: { text: '- button "Buy now" [ref=f9e1]', document: "doc-ad", slots: [] },
      7: { text: '- button "Confirm" [ref=f3e1]', document: "doc-inner", slots: [] },
    };
    const frames = new Map([
      [0, { url: "https://shop.example/", parentFrameId: -1 }],
      [5, { url: "https://shop.example/pay", parentFrameId: 0 }],
      [6, { url: "https://ads.example/", parentFrameId: 0 }],
      [7, { url: "about:srcdoc", parentFrameId: 5 }],
      [8, { url: "https://shop.example/late", parentFrameId: 0 }],
    ]);
    const numbers = new Map<number, string>();
    const calls: { frameId: number; prefix: string; depth?: number }[] = [];
    const asked: string[] = [];
    const io: FrameIO = {
      async decide(frameUrl) {
        asked.push(frameUrl);
        return decide(state, { action: "read-frame", tab: { url: TOP }, frame: { url: frameUrl } });
      },
      frames: async () => frames,
      async snapshot(frameId, url, { prefix, depth }) {
        calls.push({ frameId, prefix, ...(depth !== undefined ? { depth } : {}) });
        expect(url).toBe(frameId === 0 ? TOP : frames.get(frameId)!.url);
        return snapshots[frameId];
      },
      async prefixes(frameIds) {
        return frameIds.map((id) => {
          if (!numbers.has(id)) numbers.set(id, `f${numbers.size + 1}`);
          return numbers.get(id)!;
        });
      },
    };
    return { io, calls, asked };
  }

  it("nests each readable frame's Snapshot, and gives each frame its prefix and document", async () => {
    const { io, calls } = page();

    const result = await snapshotFrames(io, TOP, { interactive: false, depth: 4 });

    expect(result).toEqual({
      text: [
        '- button "Top" [ref=e1]',
        '- iframe "Pay":',
        '  - textbox "Card" [ref=f1e1]',
        '  - iframe "Inner":',
        '    - button "Confirm" [ref=f3e1]',
        '- iframe "Ad" [no consent for ads.example]',
        '- iframe "Late"',
      ].join("\n"),
      document: "doc-top",
      frames: { f1: "doc-pay", f3: "doc-inner" },
    });
    expect(calls).toEqual([
      { frameId: 0, prefix: "", depth: 4 },
      { frameId: 5, prefix: "f1", depth: 3 },
      { frameId: 8, prefix: "f2", depth: 3 },
      { frameId: 7, prefix: "f3", depth: 2 },
    ]);
  });

  it("asks the policy about each frame with the URL its content belongs to", async () => {
    const { io, asked } = page();

    await snapshotFrames(io, TOP, { interactive: false });

    // The about:srcdoc frame's content is its parent's.
    expect(asked.sort()).toEqual(["https://ads.example/", "https://shop.example/late", "https://shop.example/pay", "https://shop.example/pay"]);
  });

  it("never reads a frame from another Site without its consent, and marks its line", async () => {
    const { io, calls } = page();

    const { text } = await snapshotFrames(io, TOP, { interactive: false });

    expect(calls.map((c) => c.frameId)).not.toContain(6);
    expect(text).toMatch(/^- iframe "Ad" \[no consent for ads\.example\]$/m);
    expect(text).not.toContain("Buy now");
  });

  it("marks a frame from a Blocked site as blocked, and never reads it", async () => {
    const { io, calls } = page({ grants: [{ site: "shop.example", level: "read" }], blocked: ["ads.example"] });

    const { text } = await snapshotFrames(io, TOP, { interactive: false });

    expect(calls.map((c) => c.frameId)).not.toContain(6);
    expect(text).toMatch(/^- iframe "Ad" \[blocked: ads\.example\]$/m);
  });

  it("reads a frame from another Site once the policy allows it, with its own prefix and document", async () => {
    const { io } = page({ grants: [{ site: "shop.example", level: "read" }, { site: "ads.example", level: "read" }], blocked: [] });

    const result = await snapshotFrames(io, TOP, { interactive: false });

    expect(result.text).toContain('- iframe "Ad":\n  - button "Buy now" [ref=f9e1]');
    expect(Object.values(result.frames)).toContain("doc-ad");
  });

  it("fails when the top frame can't be read", async () => {
    const { io } = page();
    io.snapshot = async () => undefined;

    await expect(snapshotFrames(io, TOP, { interactive: false })).rejects.toThrow(/changed while it was being read/);
  });

  it("nests from a frame's own Snapshot, as a scoped Snapshot inside a frame needs", async () => {
    const { io, calls } = page();
    // The Pay frame's scoped Snapshot: its about:srcdoc child belongs to the Pay frame's Site.
    const scoped: FrameSnapshot = {
      text: ['- group "Card":', '  - iframe "Inner"'].join("\n"),
      document: "doc-pay",
      slots: [{ line: 1, indent: "  ", frameId: 7 }],
    };

    const result = await nestFrameSnapshots(io, TOP, scoped, "https://shop.example/pay", { interactive: true });

    expect(result).toEqual({
      // The fake frame's text is fixed; the prefix it was asked for is checked below.
      text: ['- group "Card":', '  - iframe "Inner":', '    - button "Confirm" [ref=f3e1]'].join("\n"),
      frames: { f1: "doc-inner" },
    });
    expect(calls).toEqual([{ frameId: 7, prefix: "f1" }]);
  });
});
