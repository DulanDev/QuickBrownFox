import { describe, expect, it } from "vitest";
import {
  effectiveUrl,
  frameReadable,
  nestFrames,
  nestFrameSnapshots,
  snapshotFrames,
  splitRef,
  type FrameIO,
  type FrameSnapshot,
} from "../src/frames.ts";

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

describe("frameReadable", () => {
  it("reads a frame on the top page's Site, subdomains included", () => {
    expect(frameReadable("https://shop.example/", "https://shop.example/a")).toBe(true);
    expect(frameReadable("https://shop.example/", "https://pay.shop.example/")).toBe(true);
  });

  it("does not read a frame from another Site, or a page QuickBrownFox never reads", () => {
    expect(frameReadable("https://shop.example/", "https://ads.example/")).toBe(false);
    expect(frameReadable("https://shop.example/", "data:text/html,hi")).toBe(false);
    expect(frameReadable("https://shop.example/", "moz-extension://abc/page.html")).toBe(false);
  });
});

describe("snapshotFrames", () => {
  const TOP = "https://shop.example/";
  /**
   * A page in frames: the top frame (0) has a same-Site iframe (5) with one
   * nested in it (7), a cross-Site iframe (6), and an iframe that is not ready (8).
   */
  function page(): { io: FrameIO; calls: { frameId: number; prefix: string; depth?: number }[] } {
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
    const io: FrameIO = {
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
    return { io, calls };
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
        '- iframe "Ad"',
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

  it("never reads a frame from another Site", async () => {
    const { io, calls } = page();

    await snapshotFrames(io, TOP, { interactive: false });

    expect(calls.map((c) => c.frameId)).not.toContain(6);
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
