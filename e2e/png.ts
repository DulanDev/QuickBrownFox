/** Reads the images `screenshot` returns, so that a test can check a pixel. */
import { inflateSync } from "node:zlib";
import { expect } from "vitest";
import type { BrowserReply } from "./harness.ts";

/** The one image a successful reply carries, decoded. */
export function imageOf(reply: BrowserReply): Png {
  expect(reply.isError, reply.text).toBe(false);
  expect(reply.images).toHaveLength(1);
  const image = reply.images![0]!;
  expect(image.mimeType).toBe("image/png");
  return decodePng(Buffer.from(image.data, "base64"));
}

interface Png {
  width: number;
  height: number;
  /** The pixel's colour as `#rrggbb`. */
  colorAt(x: number, y: number): string;
}

/** A small PNG reader, for 8-bit RGB and RGBA images such as Firefox makes: enough to check a pixel. */
function decodePng(file: Buffer): Png {
  expect(file.subarray(1, 4).toString("latin1")).toBe("PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const data: Buffer[] = [];
  while (offset < file.length) {
    const length = file.readUInt32BE(offset);
    const type = file.subarray(offset + 4, offset + 8).toString("latin1");
    const body = file.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      expect(body[8], "bit depth").toBe(8);
      channels = { 2: 3, 6: 4 }[body[9]!] ?? 0;
      expect(channels, "colour type").toBeGreaterThan(0);
    }
    if (type === "IDAT") data.push(body);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? pixels[y * stride + i - channels]! : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + i]! : 0;
      const upLeft = y > 0 && i >= channels ? pixels[(y - 1) * stride + i - channels]! : 0;
      const paeth = () => {
        const p = left + up - upLeft;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
        return a <= b && a <= c ? left : b <= c ? up : upLeft;
      };
      const predicted = [0, left, up, (left + up) >> 1, paeth()][filter]!;
      pixels[y * stride + i] = (line[i]! + predicted) & 0xff;
    }
  }
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return {
    width,
    height,
    colorAt(x, y) {
      const at = y * stride + x * channels;
      return `#${hex(pixels[at]!)}${hex(pixels[at + 1]!)}${hex(pixels[at + 2]!)}`;
    },
  };
}
