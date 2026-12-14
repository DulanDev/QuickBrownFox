import { inflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { pairThroughPopup, startHarness, type App, type BrowserReply, type Firefox, type Harness } from "./harness.ts";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** A paired App with Read consent for qbf.test, its agent tab on the screenshot fixture. */
async function withRead(path = "/screenshot/page.html"): Promise<{ app: App; firefox: Firefox; url: string }> {
  harness = await startHarness();
  const firefox = await harness.launchFirefox();
  const app = await harness.connectApp("Test App");
  await pairThroughPopup(app, firefox);
  const url = harness.siteUrl("qbf.test", path);
  await app.browser(`goto ${url}`);
  expect((await app.browser("screenshot")).text).toMatch(/no Read consent for qbf\.test/);
  const popup = await firefox.openPopup();
  await popup.waitForText(/Test App asks to read qbf\.test/);
  await popup.click("Allow Read for qbf.test");
  await popup.waitForText(/Sites agents may read\n+qbf\.test/i);
  return { app, firefox, url };
}

/** The one image a successful reply carries, decoded. */
function imageOf(reply: BrowserReply): Png {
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

describe("screenshot", () => {
  it("draws the visible part of a background agent tab, an element out of view, and the whole page", async () => {
    const { app, firefox } = await withRead();

    const view = await app.browser("screenshot");
    expect(view.text).toMatch(/^✓ screenshot\nimage of the visible part of the tab: [\d,]+×[\d,]+ px, PNG$/);
    const viewImage = imageOf(view);
    expect(viewImage.colorAt(5, 5)).toBe("#0000ff");
    expect(viewImage.height).toBeLessThan(2_000);
    // The tab stayed in the background: the user's own tab is still in front.
    expect((await firefox.tabs()).find((t) => t.url.includes("/screenshot/"))?.active).toBe(false);

    const element = await app.browser("screenshot #red");
    expect(element.text).toBe("✓ screenshot #red\nimage of #red: 200×100 px, PNG");
    const red = imageOf(element);
    expect([red.width, red.height]).toEqual([200, 100]);
    expect(red.colorAt(100, 50)).toBe("#ff0000");
    expect(red.colorAt(0, 0)).toBe("#ff0000");
    expect(red.colorAt(199, 99)).toBe("#ff0000");

    const full = await app.browser("screenshot --full");
    expect(full.text).toMatch(/^✓ screenshot --full\nimage of the whole page: [\d,]+×3,000 px, PNG$/);
    const page = imageOf(full);
    expect(page.height).toBe(3_000);
    expect(page.colorAt(5, 5)).toBe("#0000ff");
    expect(page.colorAt(100, 2_050)).toBe("#ff0000");
    expect(page.colorAt(5, 2_950)).toBe("#00ff00");
    expect((await firefox.tabs()).find((t) => t.url.includes("/screenshot/"))?.active).toBe(false);
  });

  it("scales and cuts a huge page to the size cap, and says so", async () => {
    const { app } = await withRead("/screenshot/page.html?tall");

    const reply = await app.browser("screenshot --full");
    expect(reply.text).toMatch(
      /^✓ screenshot --full\nimage of the whole page: [\d,]+×4,000 px, PNG\n\[cut to fit the size cap: shows the top 8,000 of 42,100 px\. .*\]\n\[scaled to 50% to fit the size cap: the page is [\d,]+×42,100 px\]$/,
    );
    const image = imageOf(reply);
    expect(image.height).toBe(4_000);
    expect(image.colorAt(50, 1_025)).toBe("#ff0000");
  });

  it("needs Read consent only, works on a user tab, and leaves the image out of the audit log", async () => {
    const { app, firefox, url } = await withRead();

    await firefox.openTab(url);
    const list = await app.browser("tab list");
    const userTab = /tab (\d+) \(in front\): Screenshot/.exec(list.text)?.[1];
    expect(userTab, list.text).toBeDefined();
    const reply = await app.browser(`tab select ${userTab}\nscreenshot #red`);
    expect(reply.text).toMatch(/✓ screenshot #red\nimage of #red: 200×100 px, PNG$/);
    expect(imageOf(reply).colorAt(10, 10)).toBe("#ff0000");

    const popup = await firefox.openPopup();
    const text = await popup.waitForText(/screenshot #red · qbf\.test · ok/);
    expect(text).toMatch(/screenshot · qbf\.test · refused: no Read consent for qbf\.test\./);
    expect(text).not.toContain(reply.images![0]!.data.slice(0, 40));
  });

  it("fails on a hidden element, on an element in a frame, and with a target and --full", async () => {
    const { app } = await withRead();
    expect((await app.browser("screenshot e1 --full")).text).toMatch(/--full takes no target/);
    const hidden = await app.browser("screenshot #empty");
    expect(hidden.isError).toBe(true);
    expect(hidden.text).toMatch(/#empty is not visible, so there is nothing to draw/);
    expect(hidden.images).toBeUndefined();

    // An element in a frame is refused; the frame's iframe element is drawn instead.
    await app.browser(`goto ${harness!.siteUrl("qbf.test", "/frames/checkout.html")}`);
    const inFrame = await app.browser("screenshot getByRole('button', {name: 'Pay'})");
    expect(inFrame.isError).toBe(true);
    expect(inFrame.text).toMatch(/is inside a frame, and screenshot draws elements of the top frame only/);
    expect(imageOf(await app.browser('screenshot "iframe[title=Payment]"')).width).toBeGreaterThan(0);
  });

  it("documents itself in help", async () => {
    harness = await startHarness();
    const app = await harness.connectApp("Test App");
    expect((await app.browser("help")).text).toMatch(/^ {2}screenshot +Take an image/m);
    expect((await app.browser("help screenshot")).text).toMatch(/^Usage: screenshot \[<target>\] \[--full\]$/m);
  });
});
