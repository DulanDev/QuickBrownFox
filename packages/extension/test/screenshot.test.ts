import { describe, expect, it } from "vitest";
import { captureWithinCap, planCapture, type CaptureOptions } from "../src/screenshot.ts";

const limits = { maxSide: 1_000, minScale: 0.5 };

describe("planCapture", () => {
  it("keeps a region that fits at full size", () => {
    expect(planCapture({ x: 0, y: 100, width: 800, height: 600 }, limits)).toEqual({
      rect: { x: 0, y: 100, width: 800, height: 600 },
      scale: 1,
    });
  });

  it("covers every pixel a region with fractions touches", () => {
    expect(planCapture({ x: 10.5, y: 20.25, width: 100, height: 50.5 }, limits).rect).toEqual({ x: 10, y: 20, width: 101, height: 51 });
  });

  it("scales a region too large down until its longest side fits", () => {
    expect(planCapture({ x: 0, y: 0, width: 800, height: 1_600 }, limits)).toEqual({
      rect: { x: 0, y: 0, width: 800, height: 1_600 },
      scale: 0.625,
    });
  });

  it("scales no lower than the least scale, and cuts the height instead", () => {
    expect(planCapture({ x: 0, y: 0, width: 800, height: 10_000 }, limits)).toEqual({
      rect: { x: 0, y: 0, width: 800, height: 2_000 },
      scale: 0.5,
      cutAt: 2_000,
    });
  });

  it("scales a very wide region below the least scale, so its width always fits", () => {
    expect(planCapture({ x: 0, y: 0, width: 4_000, height: 10_000 }, limits)).toEqual({
      rect: { x: 0, y: 0, width: 4_000, height: 4_000 },
      scale: 0.25,
      cutAt: 4_000,
    });
  });
});

describe("captureWithinCap", () => {
  const plan = { rect: { x: 0, y: 0, width: 800, height: 600 }, scale: 1 };

  /** A capture whose data URL is as long as `sizes` says for each attempt in turn. */
  const fakeCapture = (sizes: number[]) => {
    const calls: CaptureOptions[] = [];
    const capture = async (options: CaptureOptions) => {
      calls.push(options);
      const size = sizes[calls.length - 1] ?? 0;
      return `data:image/${options.format};base64,${"A".repeat(size)}`;
    };
    return { calls, capture };
  };

  it("sends a PNG that fits as it is", async () => {
    const { calls, capture } = fakeCapture([100]);
    const image = await captureWithinCap(capture, plan, 1_000);
    expect(calls).toEqual([{ format: "png", rect: plan.rect, scale: 1 }]);
    expect(image).toEqual({ data: "A".repeat(100), mimeType: "image/png", width: 800, height: 600, scale: 1 });
  });

  it("sends a JPEG when the PNG is too large, then scales down until it fits", async () => {
    const { calls, capture } = fakeCapture([5_000, 3_000, 900]);
    const image = await captureWithinCap(capture, plan, 1_000);
    expect(calls.map((c) => [c.format, c.scale])).toEqual([
      ["png", 1],
      ["jpeg", 1],
      ["jpeg", 0.5],
    ]);
    expect(image).toMatchObject({ mimeType: "image/jpeg", width: 400, height: 300, scale: 0.5 });
  });

  it("fails when even the smallest attempt is too large", async () => {
    const { capture } = fakeCapture([5_000, 5_000, 5_000, 5_000]);
    await expect(captureWithinCap(capture, plan, 1_000)).rejects.toThrow(/too large/);
  });
});
