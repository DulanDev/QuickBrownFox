/**
 * Screenshots within the size caps: which part of the page to draw and at
 * what scale, and the encodings to try until the image is small enough.
 * It makes no WebExtension calls (the capture is passed in), so it can be
 * tested on its own.
 */
import { MAX_SCREENSHOT_CHARS, MAX_SCREENSHOT_SIDE, MIN_SCREENSHOT_SCALE, type ScreenshotResult } from "@quickbrownfox/protocol";

/** A part of the page, in CSS pixels from the top left of the document. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What to draw: the region, maybe cut, and the scale to draw it at. */
export interface CapturePlan {
  rect: Region;
  scale: number;
  /** The CSS pixels from the region's top the plan keeps, if it cut the region. */
  cutAt?: number;
}

export interface CaptureLimits {
  /** The longest side of the image, in pixels. */
  maxSide: number;
  /** The least the region is scaled to fit `maxSide`: a taller region is cut instead. */
  minScale: number;
}

const LIMITS: CaptureLimits = { maxSide: MAX_SCREENSHOT_SIDE, minScale: MIN_SCREENSHOT_SCALE };

/**
 * How to draw `region` within the limits. It is scaled down until its
 * longest side fits, but no lower than the least scale: a region taller than
 * that allows is cut at the bottom. A region too wide even at the least scale
 * is scaled further, so its width always fits.
 */
export function planCapture(region: Region, limits: CaptureLimits = LIMITS): CapturePlan {
  const x = Math.floor(region.x);
  const y = Math.floor(region.y);
  const rect = { x, y, width: Math.ceil(region.x + region.width) - x, height: Math.ceil(region.y + region.height) - y };
  const fit = Math.min(1, limits.maxSide / rect.width, limits.maxSide / rect.height);
  if (fit >= limits.minScale) return { rect, scale: fit };
  const scale = Math.min(limits.minScale, limits.maxSide / rect.width);
  const cutAt = Math.floor(limits.maxSide / scale);
  return { rect: { ...rect, height: cutAt }, scale, cutAt };
}

/** What `tabs.captureTab` takes, as `captureWithinCap` asks for it. */
export interface CaptureOptions {
  format: "png" | "jpeg";
  quality?: number;
  rect: Region;
  scale: number;
}

/** A capture function: `tabs.captureTab` for one tab, which returns a data URL. */
export type Capture = (options: CaptureOptions) => Promise<string>;

/** The JPEG quality used when a PNG is too large. */
const JPEG_QUALITY = 85;

/** The encodings to try in turn: PNG, then JPEG at the plan's scale, then JPEG at half and a quarter of it. */
const ATTEMPTS = [
  { format: "png", shrink: 1 },
  { format: "jpeg", shrink: 1 },
  { format: "jpeg", shrink: 0.5 },
  { format: "jpeg", shrink: 0.25 },
] as const;

/** A screenshot as `captureWithinCap` returns it: the result less what the caller knows. */
export type CapturedImage = Omit<ScreenshotResult, "asked" | "cutAt">;

/**
 * Draws the plan, trying smaller encodings until the image takes at most
 * `maxChars` base64 characters. Fails if even the smallest one is too large.
 */
export async function captureWithinCap(capture: Capture, plan: CapturePlan, maxChars = MAX_SCREENSHOT_CHARS): Promise<CapturedImage> {
  for (const { format, shrink } of ATTEMPTS) {
    const scale = plan.scale * shrink;
    const options: CaptureOptions = { format, rect: plan.rect, scale, ...(format === "jpeg" ? { quality: JPEG_QUALITY } : {}) };
    const url = await capture(options);
    const data = url.slice(url.indexOf(",") + 1);
    if (data.length > maxChars) continue;
    return {
      data,
      mimeType: format === "png" ? "image/png" : "image/jpeg",
      width: Math.max(1, Math.round(plan.rect.width * scale)),
      height: Math.max(1, Math.round(plan.rect.height * scale)),
      scale,
    };
  }
  throw new Error("the image is too large to send, even scaled down. Take a screenshot of one element instead.");
}
