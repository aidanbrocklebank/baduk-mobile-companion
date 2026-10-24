// JPEG loading for the Node tools, honouring EXIF orientation like the browser does
// (createImageBitmap with imageOrientation: "from-image"). Phone photos are often stored sideways
// with an orientation tag; ignoring it would make the tools see a rotated board.

import { readFileSync } from "node:fs";
import jpeg from "jpeg-js";
import type { RGBAImage } from "../src/vision";

/** EXIF orientation (1-8) from a JPEG's APP1 segment, or 1 if absent. */
function exifOrientation(buf: Buffer): number {
  let off = 2;
  while (off + 4 < buf.length && buf[off] === 0xff) {
    const marker = buf[off + 1];
    const len = buf.readUInt16BE(off + 2);
    if (marker === 0xe1 && buf.toString("ascii", off + 4, off + 10) === "Exif\0\0") {
      const tiff = off + 10;
      const le = buf.toString("ascii", tiff, tiff + 2) === "II";
      const u16 = (p: number) => (le ? buf.readUInt16LE(p) : buf.readUInt16BE(p));
      const u32 = (p: number) => (le ? buf.readUInt32LE(p) : buf.readUInt32BE(p));
      const ifd = tiff + u32(tiff + 4);
      const entries = u16(ifd);
      for (let i = 0; i < entries; i++) {
        const e = ifd + 2 + i * 12;
        if (u16(e) === 0x0112) return u16(e + 8);
      }
      return 1;
    }
    if (marker === 0xda) break; // start of scan: no more metadata
    off += 2 + len;
  }
  return 1;
}

/** Applies an EXIF orientation so the result is upright as a viewer would show it. */
function orient(img: RGBAImage, o: number): RGBAImage {
  if (o === 1) return img;
  const { width: w, height: h, data } = img;
  const swap = o >= 5;
  const W = swap ? h : w, H = swap ? w : h;
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Source pixel for destination (x, y), per the EXIF orientation definitions.
      let sx: number, sy: number;
      switch (o) {
        case 2: sx = w - 1 - x; sy = y; break;
        case 3: sx = w - 1 - x; sy = h - 1 - y; break;
        case 4: sx = x; sy = h - 1 - y; break;
        case 5: sx = y; sy = x; break;
        case 6: sx = y; sy = h - 1 - x; break;
        case 7: sx = w - 1 - y; sy = h - 1 - x; break;
        default: sx = w - 1 - y; sy = x; break; // 8
      }
      const si = (sy * w + sx) * 4, di = (y * W + x) * 4;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
      out[di + 3] = 255;
    }
  }
  return { width: W, height: H, data: out };
}

export function loadJpeg(path: string): RGBAImage {
  const buf = readFileSync(path);
  const img = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 2048 }) as RGBAImage;
  return orient(img, exifOrientation(buf));
}
