// Draws rectangle outlines on a PNG, for `datasets_image`: the agent sees the boxes on
// the image, not only their numbers. It reads 8-bit grey, grey with alpha, RGB and RGBA
// images that are not interlaced, which is what the labelling pages are; any other image
// is left alone (`undefined`). No dependency: `node:zlib` and a CRC table.
import { deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Pixels of the largest image that is drawn on; a larger image is shown as it is. */
export const DRAW_PIXELS_MAX = 40_000_000;

export type Rgb = [number, number, number];

export interface Rect {
  /** `[x0, y0, x1, y1]` in pixels. */
  box: [number, number, number, number];
  color: Rgb;
  /** A dashed outline, for a region that counts for nothing (an ignore region). */
  dashed?: boolean;
}

/** Colours that tell labels apart, in the order of the dataset's labels. */
export const PALETTE: Rgb[] = [
  [230, 25, 75],
  [0, 130, 200],
  [60, 180, 75],
  [245, 130, 48],
  [145, 30, 180],
  [0, 128, 128],
  [240, 50, 230],
  [128, 128, 0],
];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface Decoded {
  width: number;
  height: number;
  /** Samples per pixel: 1 (grey), 2 (grey, alpha), 3 (RGB) or 4 (RGBA). */
  channels: 1 | 2 | 3 | 4;
  /** Unfiltered rows, `width * channels` bytes each. */
  pixels: Uint8Array;
}

const CHANNELS: Record<number, 1 | 2 | 3 | 4> = { 0: 1, 4: 2, 2: 3, 6: 4 };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** The pixels of a PNG, or `undefined` when it is not a plain 8-bit, non-interlaced image. */
export function decodePng(png: Uint8Array): Decoded | undefined {
  if (png.length < 33 || SIGNATURE.some((byte, n) => png[n] !== byte))
    return undefined;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let width = 0;
  let height = 0;
  let channels: 1 | 2 | 3 | 4 | undefined;
  const parts: Uint8Array[] = [];
  let at = 8;
  while (at + 12 <= png.length) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const data = png.subarray(at + 8, at + 8 + length);
    if (data.length !== length) return undefined;
    if (type === "IHDR") {
      if (length !== 13) return undefined;
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const depth = data[8];
      const colorType = data[9];
      const interlace = data[12];
      if (depth !== 8 || interlace !== 0 || colorType === undefined)
        return undefined;
      channels = CHANNELS[colorType];
    } else if (type === "IDAT") parts.push(data);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (!channels || width < 1 || height < 1 || width * height > DRAW_PIXELS_MAX)
    return undefined;
  const stride = width * channels;
  let raw: Uint8Array;
  try {
    raw = inflateSync(Buffer.concat(parts));
  } catch {
    return undefined;
  }
  if (raw.length !== height * (stride + 1)) return undefined;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    const source = y * (stride + 1) + 1;
    const row = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[row + x - channels]! : 0;
      const up = y > 0 ? pixels[row - stride + x]! : 0;
      const upLeft =
        y > 0 && x >= channels ? pixels[row - stride + x - channels]! : 0;
      const value = raw[source + x]!;
      let add: number;
      switch (filter) {
        case 0:
          add = 0;
          break;
        case 1:
          add = left;
          break;
        case 2:
          add = up;
          break;
        case 3:
          add = (left + up) >> 1;
          break;
        case 4:
          add = paeth(left, up, upLeft);
          break;
        default:
          return undefined;
      }
      pixels[row + x] = (value + add) & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

/** A PNG of the pixels, every row unfiltered. */
export function encodePng(image: Decoded): Uint8Array {
  const { width, height, channels, pixels } = image;
  const stride = width * channels;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(
      pixels.subarray(y * stride, (y + 1) * stride),
      y * (stride + 1) + 1,
    );
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    out.set(data, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = { 1: 0, 2: 4, 3: 2, 4: 6 }[channels];
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(SIGNATURE),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", new Uint8Array(0)),
    ]),
  );
}

function put(image: Decoded, x: number, y: number, color: Rgb): void {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const at = (y * image.width + x) * image.channels;
  const { pixels, channels } = image;
  if (channels >= 3) {
    pixels[at] = color[0];
    pixels[at + 1] = color[1];
    pixels[at + 2] = color[2];
    if (channels === 4) pixels[at + 3] = 255;
  } else {
    pixels[at] = Math.round(
      0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2],
    );
    if (channels === 2) pixels[at + 1] = 255;
  }
}

/** The outline of one rectangle, `thickness` pixels wide, dashed when asked. */
function outline(image: Decoded, rect: Rect, thickness: number): void {
  const [ax, ay, bx, by] = rect.box;
  const x0 = Math.round(Math.min(ax, bx));
  const x1 = Math.round(Math.max(ax, bx));
  const y0 = Math.round(Math.min(ay, by));
  const y1 = Math.round(Math.max(ay, by));
  const dash = Math.max(6, thickness * 4);
  const on = (n: number) => !rect.dashed || Math.floor(n / dash) % 2 === 0;
  for (let t = 0; t < thickness; t += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (!on(x - x0)) continue;
      put(image, x, y0 + t, rect.color);
      put(image, x, y1 - t, rect.color);
    }
    for (let y = y0; y <= y1; y += 1) {
      if (!on(y - y0)) continue;
      put(image, x0 + t, y, rect.color);
      put(image, x1 - t, y, rect.color);
    }
  }
}

/**
 * The PNG with the rectangles drawn on it, or `undefined` when the image is not one this
 * draws on. A rectangle outside the image draws nothing.
 */
export function drawBoxes(
  png: Uint8Array,
  rects: Rect[],
): Uint8Array | undefined {
  const image = decodePng(png);
  if (!image) return undefined;
  const thickness = Math.max(
    2,
    Math.round(Math.max(image.width, image.height) / 500),
  );
  for (const rect of rects) outline(image, rect, thickness);
  return encodePng(image);
}
