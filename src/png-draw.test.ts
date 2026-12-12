import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { PALETTE, decodePng, drawBoxes, encodePng } from "./png-draw.js";

/** A PNG whose rows use the five filter types in turn, so the decoder has to undo each. */
function filtered(
  width: number,
  height: number,
  channels: 1 | 2 | 3 | 4,
  pixel: (x: number, y: number, c: number) => number,
) {
  const stride = width * channels;
  const rows: number[][] = [];
  for (let y = 0; y < height; y += 1)
    rows.push(
      Array.from({ length: stride }, (_, i) =>
        pixel(Math.floor(i / channels), y, i % channels),
      ),
    );
  const out: number[] = [];
  for (let y = 0; y < height; y += 1) {
    const filter = y % 5;
    out.push(filter);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? rows[y]![x - channels]! : 0;
      const up = y > 0 ? rows[y - 1]![x]! : 0;
      const upLeft = y > 0 && x >= channels ? rows[y - 1]![x - channels]! : 0;
      const p = left + up - upLeft;
      const pa = Math.abs(p - left);
      const pb = Math.abs(p - up);
      const pc = Math.abs(p - upLeft);
      const predictor = [
        0,
        left,
        up,
        (left + up) >> 1,
        pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft,
      ][filter]!;
      out.push((rows[y]![x]! - predictor) & 0xff);
    }
  }
  // Reuse the encoder's chunking: build the file by hand around the filtered rows.
  const reference = encodePng({
    width,
    height,
    channels,
    pixels: new Uint8Array(width * height * channels),
  });
  const bytes = Buffer.from(reference);
  const idatAt = bytes.indexOf("IDAT") - 4;
  const idatLength = bytes.readUInt32BE(idatAt);
  const head = bytes.subarray(0, idatAt);
  const tail = bytes.subarray(idatAt + 12 + idatLength);
  const data = deflateSync(Buffer.from(out));
  const idat = Buffer.alloc(12 + data.length);
  idat.writeUInt32BE(data.length, 0);
  idat.write("IDAT", 4, "latin1");
  idat.set(data, 8);
  return new Uint8Array(Buffer.concat([head, idat, tail]));
}

const pixelAt = (
  image: NonNullable<ReturnType<typeof decodePng>>,
  x: number,
  y: number,
) =>
  Array.from(
    image.pixels.subarray(
      (y * image.width + x) * image.channels,
      (y * image.width + x + 1) * image.channels,
    ),
  );

test("decodePng undoes the five row filters, for grey, RGB and RGBA", () => {
  for (const channels of [1, 2, 3, 4] as const) {
    const make = (x: number, y: number, c: number) =>
      (x * 7 + y * 13 + c * 29) & 0xff;
    const decoded = decodePng(filtered(12, 10, channels, make));
    assert.ok(decoded, `channels ${channels}`);
    assert.equal(decoded.channels, channels);
    for (let y = 0; y < 10; y += 1)
      for (let x = 0; x < 12; x += 1)
        assert.deepEqual(
          pixelAt(decoded, x, y),
          Array.from({ length: channels }, (_, c) => make(x, y, c)),
          `${channels} channels at ${x},${y}`,
        );
  }
});

test("drawBoxes paints the outline of each box and leaves the rest of the image alone", () => {
  const white = filtered(40, 30, 3, () => 255);
  const drawn = drawBoxes(white, [
    { box: [5, 5, 25, 20], color: PALETTE[0]! },
    { box: [30, 2, 38, 8], color: [128, 128, 128], dashed: true },
  ]);
  assert.ok(drawn);
  const image = decodePng(drawn);
  assert.ok(image);
  assert.deepEqual(pixelAt(image, 5, 5), PALETTE[0]);
  assert.deepEqual(pixelAt(image, 25, 20), PALETTE[0]);
  assert.deepEqual(pixelAt(image, 15, 5), PALETTE[0], "top edge");
  assert.deepEqual(pixelAt(image, 5, 12), PALETTE[0], "left edge");
  assert.deepEqual(
    pixelAt(image, 15, 12),
    [255, 255, 255],
    "inside stays white",
  );
  assert.deepEqual(
    pixelAt(image, 1, 1),
    [255, 255, 255],
    "outside stays white",
  );
  // a box outside the image draws nothing and does not fail
  const outside = drawBoxes(white, [
    { box: [100, 100, 120, 120], color: PALETTE[1]! },
  ]);
  assert.ok(outside);
  assert.deepEqual(decodePng(outside)!.pixels, decodePng(white)!.pixels);
});

test("an image that is not a plain 8-bit PNG is left alone", () => {
  assert.equal(drawBoxes(new Uint8Array([1, 2, 3]), []), undefined);
  assert.equal(
    drawBoxes(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
      [],
    ),
    undefined,
  );
  const sixteen = Buffer.from(filtered(4, 4, 3, () => 0));
  sixteen[24] = 16; // bit depth
  assert.equal(drawBoxes(new Uint8Array(sixteen), []), undefined);
});
