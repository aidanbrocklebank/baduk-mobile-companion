// Runs board detection + classification on every photo in samples/, writes overlay images,
// and compares against samples/<name>.txt ground truth where present.
//
//   npx tsx tools/run-samples.ts [outDir] [samplesDir]
//
// Ground truth format: one row per line, far edge of the photo first, using . B W.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import jpeg from "jpeg-js";
import { BLACK, WHITE, type Stone } from "../src/board";
import { applyH, type Pt } from "../src/geometry";
import { classify, detectGrid, downscale, type RGBAImage } from "../src/vision";
import { loadJpeg } from "./jpeg";

const outDir = process.argv[2] ?? "out";
const SAMPLES = process.argv[3] ?? "samples";
mkdirSync(outDir, { recursive: true });

type RGB = [number, number, number];

function setPx(img: RGBAImage, x: number, y: number, c: RGB) {
  x = Math.round(x);
  y = Math.round(y);
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4;
  img.data[i] = c[0];
  img.data[i + 1] = c[1];
  img.data[i + 2] = c[2];
}

function line(img: RGBAImage, a: Pt, b: Pt, c: RGB, w: number) {
  const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y));
  for (let k = 0; k <= n; k++) {
    const x = a.x + ((b.x - a.x) * k) / n, y = a.y + ((b.y - a.y) * k) / n;
    for (let dx = -w; dx <= w; dx++) for (let dy = -w; dy <= w; dy++) setPx(img, x + dx, y + dy, c);
  }
}

function ring(img: RGBAImage, p: Pt, r: number, c: RGB, w: number) {
  for (let t = 0; t < 360; t += 1) {
    for (let k = 0; k < w; k++) {
      const rr = r - k;
      setPx(img, p.x + rr * Math.cos((t * Math.PI) / 180), p.y + rr * Math.sin((t * Math.PI) / 180), c);
    }
  }
}

const sym = (s: Stone) => (s === BLACK ? "B" : s === WHITE ? "W" : ".");

let totalWrong = 0, totalChecked = 0;
for (const file of readdirSync(SAMPLES).filter((f) => /\.jpe?g$/i.test(f)).sort()) {
  const name = basename(file).replace(/\.jpe?g$/i, "");
  let img: RGBAImage;
  try {
    // The app shrinks photos to 1600 px before reading them (MAX_PHOTO_SIDE); do the same.
    img = downscale(loadJpeg(join(SAMPLES, file)), 1600).img as RGBAImage;
  } catch (e) {
    console.log(`${name}: can't decode (${(e as Error).message})`);
    continue;
  }
  const t0 = performance.now();
  const det = detectGrid(img);
  if (!det) {
    console.log(`${name}: no board found`);
    continue;
  }
  const cls = classify(img, det.grid);
  const ms = performance.now() - t0;
  const n = det.grid.size;

  const rows: string[] = [];
  for (let y = 0; y < n; y++) rows.push(cls.stones.slice(y * n, (y + 1) * n).map(sym).join(""));

  let report = "";
  const truthFile = join(SAMPLES, `${name}.txt`);
  const wrong = new Set<number>();
  if (existsSync(truthFile)) {
    const truth = readFileSync(truthFile, "utf8").trim().split(/\r?\n/).map((r) => r.trim());
    if (truth.length !== n) report = ` SIZE MISMATCH (truth ${truth.length})`;
    else {
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (truth[y][x] !== rows[y][x]) wrong.add(y * n + x);
      report = ` ${wrong.size} wrong`;
      totalWrong += wrong.size;
      totalChecked += n * n;
    }
  }
  console.log(`${name}: ${n}x${n}, ${ms.toFixed(0)} ms${report}`);
  rows.forEach((r, y) => console.log("   " + r + "   " + r.split("").map((_, x) => (wrong.has(y * n + x) ? "^" : " ")).join("")));

  // Overlay: board quad blue, grid red, stone calls as dots, low confidence / errors ringed.
  const scale = Math.max(img.width, img.height) / 1000;
  const lw = Math.max(1, Math.round(scale));
  for (let k = 0; k < 4; k++) line(img, det.quad[k], det.quad[(k + 1) % 4], [0, 120, 255], lw);
  for (let i = 0; i < n; i++) {
    line(img, applyH(det.grid.H, { x: i, y: 0 }), applyH(det.grid.H, { x: i, y: n - 1 }), [255, 0, 0], lw);
    line(img, applyH(det.grid.H, { x: 0, y: i }), applyH(det.grid.H, { x: n - 1, y: i }), [255, 0, 0], lw);
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const k = y * n + x;
      const p = applyH(det.grid.H, { x, y });
      const s = cls.stones[k];
      if (s !== 0) ring(img, p, 6 * scale, s === BLACK ? [0, 255, 0] : [255, 0, 255], 4 * lw);
      if (wrong.has(k)) ring(img, p, 16 * scale, [255, 255, 0], 2 * lw);
      else if (cls.confidence[k] < 0.25) ring(img, p, 14 * scale, [255, 140, 0], lw);
    }
  }
  writeFileSync(join(outDir, `${name}.jpg`), jpeg.encode({ ...img, data: Buffer.from(img.data) } as never, 85).data);
}
if (totalChecked) console.log(`TOTAL: ${totalWrong} wrong of ${totalChecked} points`);
