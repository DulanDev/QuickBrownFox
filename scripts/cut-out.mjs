// Firefox's --screenshot has no transparency: it paints the page on white. So a picture with
// a transparent background is drawn twice, on white and on black, and the difference between
// the two gives each pixel's alpha.

import { crc32, deflateSync, inflateSync } from "node:zlib";

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** The size and pixels of a PNG as Firefox writes them: 8-bit RGB or RGBA, not interlaced. */
function decode(png) {
  let header;
  const data = [];
  for (let at = signature.length; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") header = body;
    if (type === "IDAT") data.push(body);
    at += length + 12;
  }
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const channels = { 2: 3, 6: 4 }[header[9]];
  if (header[8] !== 8 || !channels || header[12] !== 0) throw new Error("unexpected PNG format");

  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const left = x >= channels ? pixels[i - channels] : 0;
      const up = y > 0 ? pixels[i - stride] : 0;
      const corner = x >= channels && y > 0 ? pixels[i - stride - channels] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const toLeft = Math.abs(up - corner);
        const toUp = Math.abs(left - corner);
        const toCorner = Math.abs(left + up - 2 * corner);
        guess = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
      }
      pixels[i] = raw[y * (stride + 1) + 1 + x] + guess;
    }
  }
  return { width, height, channels, pixels };
}

function chunk(type, body) {
  const named = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const png = Buffer.alloc(named.length + 8);
  png.writeUInt32BE(body.length, 0);
  named.copy(png, 4);
  png.writeUInt32BE(crc32(named), named.length + 4);
  return png;
}

/** An RGBA PNG. Each row stores its difference from the row above, which packs well here. */
function encode(width, height, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 2;
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      raw[y * (stride + 1) + 1 + x] = pixels[i] - (y > 0 ? pixels[i - stride] : 0);
    }
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** One transparent PNG from the same picture drawn on white and on black. */
export function cutOut(onWhite, onBlack) {
  const white = decode(onWhite);
  const black = decode(onBlack);
  const { width, height } = white;
  if (black.width !== width || black.height !== height) throw new Error("the two pictures differ in size");
  const pixels = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    const w = p * white.channels;
    const b = p * black.channels;
    const difference = Math.max(...[0, 1, 2].map((c) => white.pixels[w + c] - black.pixels[b + c]));
    const alpha = 255 - Math.max(0, difference);
    if (alpha === 0) continue;
    for (let c = 0; c < 3; c++) pixels[p * 4 + c] = Math.min(255, Math.round((black.pixels[b + c] * 255) / alpha));
    pixels[p * 4 + 3] = alpha;
  }
  return encode(width, height, pixels);
}
