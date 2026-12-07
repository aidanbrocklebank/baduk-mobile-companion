// Photo -> board: find the board, fit the grid, classify each intersection.
//
// Pipeline (see TECH.md for the reasoning):
//  1. Downscale to a working image and find the grid's two line families with a Hough transform
//     over thin dark lines, giving a rough grid quadrilateral. (Fallback: the convex hull of the
//     largest wood-coloured blob.)
//  2. Rectify the quad to a square and score evenly spaced vertical/horizontal line positions
//     with a thin-dark-line filter, choosing the board size (9/13/19) that fits best.
//  3. Refine each grid line individually, intersect them and fit the final homography from
//     grid coordinates to image coordinates.
//  4. Sample a disc at each intersection and cluster (lightness, warmth) into
//     black / white / empty.

import { BLACK, EMPTY, WHITE, type Stone } from "./board";
import { applyH, fitHomography, invert3, type Mat3, type Pt } from "./geometry";

export interface RGBAImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface GridFit {
  size: number;
  /** Maps grid coordinates (x, y in 0..size-1) to original-image pixels. */
  H: Mat3;
}

export const BOARD_SIZES = [9, 13, 19];
const WORK_SIDE = 800;
const RECT = 640;

/** Grid corner intersections in image pixels: top-left, top-right, bottom-right, bottom-left. */
export function gridCorners(g: GridFit): Pt[] {
  const m = g.size - 1;
  return [{ x: 0, y: 0 }, { x: m, y: 0 }, { x: m, y: m }, { x: 0, y: m }].map((p) => applyH(g.H, p));
}

export function gridFromCorners(size: number, corners: Pt[]): GridFit {
  const m = size - 1;
  return { size, H: fitHomography([{ x: 0, y: 0 }, { x: m, y: 0 }, { x: m, y: m }, { x: 0, y: m }], corners) };
}

// ---------------------------------------------------------------------------------------------
// Image helpers

interface Work {
  img: RGBAImage;
  /** original pixels per working pixel */
  scale: number;
}

export function downscale(img: RGBAImage, maxSide: number): Work {
  const scale = Math.max(1, Math.max(img.width, img.height) / maxSide);
  const w = Math.round(img.width / scale), h = Math.round(img.height / scale);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * scale), y1 = Math.max(y0 + 1, Math.floor((y + 1) * scale));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * scale), x1 = Math.max(x0 + 1, Math.floor((x + 1) * scale));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < img.height; yy++) {
        for (let xx = x0; xx < x1 && xx < img.width; xx++) {
          const i = (yy * img.width + xx) * 4;
          r += img.data[i];
          g += img.data[i + 1];
          b += img.data[i + 2];
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return { img: { width: w, height: h, data: out }, scale };
}

function hsv(r: number, g: number, b: number): [number, number, number] {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const s = mx ? (mx - mn) / mx : 0;
  let h = 0;
  if (mx !== mn) {
    if (mx === r) h = ((g - b) / (mx - mn)) * 60;
    else if (mx === g) h = (2 + (b - r) / (mx - mn)) * 60;
    else h = (4 + (r - g) / (mx - mn)) * 60;
  }
  if (h < 0) h += 360;
  return [h, s, mx / 255];
}

function grayAt(img: RGBAImage, x: number, y: number): number {
  // bilinear
  const x0 = Math.max(0, Math.min(img.width - 2, Math.floor(x)));
  const y0 = Math.max(0, Math.min(img.height - 2, Math.floor(y)));
  const fx = Math.max(0, Math.min(1, x - x0)), fy = Math.max(0, Math.min(1, y - y0));
  const g = (xx: number, yy: number) => {
    const i = (yy * img.width + xx) * 4;
    return 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
  };
  return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
}

// ---------------------------------------------------------------------------------------------
// 1a. Rough grid quad from the grid lines themselves (preferred)
//
// Independent of board colour and background, so it copes with a wooden table, hands, or a
// board filling the frame. Each line family (near-vertical, near-horizontal) is found with a
// Hough transform over the thin-dark-line response. Grid lines meet at a common vanishing point,
// so their (slope, position) pairs lie on a straight line; fitting that rejects stray lines such
// as text or table edges.

interface HoughLine {
  /** Position across the family's direction, measured at the image centre line. */
  a: number;
  /** Slope: d(across)/d(along). */
  b: number;
  votes: number;
}

const SLOPE_MAX = 0.6; // about 31 degrees either side
const SLOPE_STEP = 0.01;

/** Thin dark line response across x (finds near-vertical lines) or across y. */
function thinLines(gray: Float32Array, w: number, h: number, acrossX: boolean, d = 2): Float32Array {
  const out = new Float32Array(w * h);
  const step = acrossX ? 1 : w;
  for (let y = d; y < h - d; y++) {
    for (let x = d; x < w - d; x++) {
      const i = y * w + x;
      const r = Math.min(gray[i - d * step], gray[i + d * step]) - gray[i];
      out[i] = r > 0 ? r : 0;
    }
  }
  return out;
}

/** Hough lines of one family. `along` is the coordinate the lines run along (y for vertical). */
function houghFamily(resp: Float32Array, w: number, h: number, vertical: boolean): HoughLine[] {
  // Keep only clearly line-like pixels.
  const sorted = Array.from(resp).filter((v) => v > 0).sort((x, y) => x - y);
  if (sorted.length < 100) return [];
  const thr = Math.max(12, sorted[Math.floor(sorted.length * 0.9)]);
  const acrossLen = vertical ? w : h, alongLen = vertical ? h : w;
  const centre = alongLen / 2;
  const nb = Math.round((2 * SLOPE_MAX) / SLOPE_STEP) + 1;
  const offset = Math.round(acrossLen * 0.5);
  const na = acrossLen * 2;
  const acc = new Float32Array(nb * na);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = resp[y * w + x];
      if (v < thr) continue;
      const across = vertical ? x : y, along = vertical ? y : x;
      for (let k = 0; k < nb; k++) {
        const b = -SLOPE_MAX + k * SLOPE_STEP;
        const ai = Math.round(across - b * (along - centre)) + offset;
        if (ai >= 0 && ai < na) acc[k * na + ai] += v;
      }
    }
  }
  let max = 0;
  for (const v of acc) if (v > max) max = v;
  const peaks: HoughLine[] = [];
  for (let k = 0; k < nb; k++) {
    for (let ai = 0; ai < na; ai++) {
      const v = acc[k * na + ai];
      if (v < max * 0.2) continue;
      let isMax = true;
      for (let dk = -3; dk <= 3 && isMax; dk++) {
        for (let da = -4; da <= 4; da++) {
          const kk = k + dk, aa = ai + da;
          if ((dk || da) && kk >= 0 && kk < nb && aa >= 0 && aa < na && acc[kk * na + aa] > v) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) peaks.push({ a: ai - offset, b: -SLOPE_MAX + k * SLOPE_STEP, votes: v });
    }
  }
  return peaks.sort((x, y) => y.votes - x.votes).slice(0, 60);
}

/**
 * The grid's lines within one family: those consistent with a shared vanishing point
 * (slope linear in position), minus stragglers separated from the rest by an outsized gap.
 */
function gridLines(peaks: HoughLine[]): HoughLine[] {
  if (peaks.length < 4) return [];
  let best: HoughLine[] = [];
  let bestVotes = 0;
  for (let i = 0; i < peaks.length; i++) {
    for (let j = i + 1; j < peaks.length; j++) {
      const p = peaks[i], q = peaks[j];
      if (Math.abs(p.a - q.a) < 3) continue;
      const k = (q.b - p.b) / (q.a - p.a), c = p.b - k * p.a;
      const inl = peaks.filter((l) => Math.abs(l.b - (k * l.a + c)) < 0.025);
      const votes = inl.reduce((s, l) => s + l.votes, 0);
      if (votes > bestVotes) {
        bestVotes = votes;
        best = inl;
      }
    }
  }
  // Merge near-duplicates (one physical line found twice), keeping the stronger.
  const lines = best.sort((x, y) => x.a - y.a).filter((l, i, arr) => i === 0 || l.a - arr[i - 1].a > 4 || l.votes > arr[i - 1].votes);
  const dedup: HoughLine[] = [];
  for (const l of lines) {
    const last = dedup[dedup.length - 1];
    if (last && l.a - last.a <= 4) {
      if (l.votes > last.votes) dedup[dedup.length - 1] = l;
    } else dedup.push(l);
  }
  return evenRun(dedup);
}

/**
 * The longest run of evenly spaced lines: the grid. Drops stray lines around it (browser bars
 * on a screen, a table edge) and between its lines (stone edges). Spacing may drift
 * gradually with perspective, and a line may be missing (hidden under stones), at a cost.
 */
function evenRun(lines: HoughLine[]): HoughLine[] {
  let best: HoughLine[] = [];
  let bestScore = 0, bestVotes = 0;
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      let s = lines[j].a - lines[i].a;
      if (s < 8) continue;
      const run = [lines[i], lines[j]];
      let misses = 0, gapsMissed = 0, expected = lines[j].a + s;
      for (let k = j + 1; k < lines.length && gapsMissed <= 1; ) {
        const l = lines[k];
        if (l.a < expected - 0.2 * s) {
          k++; // a stray line between grid lines
        } else if (l.a <= expected + 0.2 * s) {
          const prev = run[run.length - 1];
          s = (l.a - prev.a) / (gapsMissed + 1);
          run.push(l);
          gapsMissed = 0;
          expected = l.a + s;
          k++;
        } else {
          misses++;
          gapsMissed++;
          expected += s;
        }
      }
      const score = run.length - misses;
      const votes = run.reduce((t, l) => t + l.votes, 0);
      if (score > bestScore || (score === bestScore && votes > bestVotes)) {
        best = run;
        bestScore = score;
        bestVotes = votes;
      }
    }
  }
  return best.length >= 4 ? best : [];
}

/**
 * Rough grid outlines in working-image pixels (TL, TR, BR, BL), from line detection. A board has
 * as many lines across as down, so if one family found fewer lines than the other, its outer
 * lines are probably hidden (rows packed with stones break up a line). Then outlines extended
 * by the missing lines are offered too: all on one side, all on the other, or split, since
 * which side they're on isn't known. The caller keeps whichever fits the photo best.
 *
 * `minLines` is the longest evenly spaced run found with no gaps, a lower bound on the board
 * size once it's past what board edges can add to a 9×9 grid. Only then are extended outlines
 * tried: on a 9×9 board the plain outline is enough, and the extra outlines give its fit more
 * chances to slip onto a board edge.
 */
function lineQuads(img: RGBAImage): { quads: Pt[][]; minLines: number } {
  const { width: w, height: h, data } = img;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  const vLines = gridLines(houghFamily(thinLines(gray, w, h, true), w, h, true));
  const hLines = gridLines(houghFamily(thinLines(gray, w, h, false), w, h, false));
  if (vLines.length < 4 || hLines.length < 4) return { quads: [], minLines: 0 };
  const cx = w / 2, cy = h / 2;
  // vertical: x = a + b (y - cy); horizontal: y = a + b (x - cx)
  const meet = (v: HoughLine, hz: HoughLine): Pt => {
    const x = (v.a + v.b * (hz.a - hz.b * cx - cy)) / (1 - v.b * hz.b);
    return { x, y: hz.a + hz.b * (x - cx) };
  };
  const quad = (l: HoughLine, r: HoughLine, t: HoughLine, bt: HoughLine) => [meet(l, t), meet(r, t), meet(r, bt), meet(l, bt)];
  const ends = (f: HoughLine[]): [HoughLine, HoughLine] => [f[0], f[f.length - 1]];
  const quads = [quad(...ends(vLines), ...ends(hLines))];
  const minLines = Math.max(runLength(vLines), runLength(hLines));
  const short = runLength(vLines) < runLength(hLines) ? vLines : hLines;
  const missing = minLines - short.length;
  if (minLines > MAX_LINES_9 && missing > 0) {
    const splits = new Set([0, Math.round(missing / 2), missing]);
    for (const before of splits) {
      const [lo, hi] = extendFamily(short, before, missing - before);
      quads.push(short === vLines ? quad(lo, hi, ...ends(hLines)) : quad(...ends(vLines), lo, hi));
    }
  }
  return { quads, minLines };
}

/** The most lines a 9×9 board can show as one evenly spaced run: its 9 plus both board edges. */
const MAX_LINES_9 = 11;

/**
 * Lines in a family when they're all evenly spaced, else 0. Spacing drifts a little with
 * perspective; a big gap means a line was missed or the run is wood grain rather than a grid
 * (as on a heavily grained table), and then it says nothing about the board size.
 */
function runLength(f: HoughLine[]): number {
  const gaps = f.slice(1).map((l, i) => l.a - f[i].a);
  return Math.max(...gaps) < 1.5 * Math.min(...gaps) ? f.length : 0;
}

/**
 * The outermost lines of a family after adding `before` and `after` evenly spaced lines past its
 * ends. Slopes follow the family's shared vanishing point (slope linear in position).
 */
function extendFamily(f: HoughLine[], before: number, after: number): [HoughLine, HoughLine] {
  const n = f.length;
  const spacing = (f[n - 1].a - f[0].a) / (n - 1);
  const ma = f.reduce((t, l) => t + l.a, 0) / n, mb = f.reduce((t, l) => t + l.b, 0) / n;
  let sab = 0, saa = 0;
  for (const l of f) {
    sab += (l.a - ma) * (l.b - mb);
    saa += (l.a - ma) ** 2;
  }
  const k = saa ? sab / saa : 0;
  const at = (a: number): HoughLine => ({ a, b: mb + k * (a - ma), votes: 0 });
  return [at(f[0].a - before * spacing), at(f[n - 1].a + after * spacing)];
}

/** Grows a grid quad outward by `m` of its size on every side (perspective-correct). */
function expandQuad(quad: Pt[], m: number): Pt[] {
  const H = fitHomography([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], quad);
  return [{ x: -m, y: -m }, { x: 1 + m, y: -m }, { x: 1 + m, y: 1 + m }, { x: -m, y: 1 + m }].map((p) => applyH(H, p));
}

// ---------------------------------------------------------------------------------------------
// 1b. Rough board quad from wood colour (fallback)

function isWood(r: number, g: number, b: number): boolean {
  const [h, s, v] = hsv(r, g, b);
  return h >= 15 && h <= 55 && s >= 0.12 && s <= 0.85 && v >= 0.4;
}

function largestComponent(mask: Uint8Array, w: number, h: number): number[] {
  const label = new Int32Array(w * h);
  let best: number[] = [];
  let next = 1;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || label[start]) continue;
    const comp: number[] = [start];
    label[start] = next;
    for (let k = 0; k < comp.length; k++) {
      const p = comp[k], x = p % w;
      const ns = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w];
      for (const n of ns) {
        if (n >= 0 && n < w * h && mask[n] && !label[n]) {
          label[n] = next;
          comp.push(n);
        }
      }
    }
    if (comp.length > best.length) best = comp;
    next++;
  }
  return best;
}

function convexHull(pts: Pt[]): Pt[] {
  const p = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [], upper: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (const q of p.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Rough board outline in working-image pixels: TL, TR, BR, BL. */
function boardQuad(img: RGBAImage): Pt[] | null {
  const { width: w, height: h, data } = img;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = isWood(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) ? 1 : 0;
  const comp = largestComponent(mask, w, h);
  if (comp.length < w * h * 0.05) return null;
  // Row extremes are enough to define the hull.
  const minX = new Int32Array(h).fill(w), maxX = new Int32Array(h).fill(-1);
  for (const p of comp) {
    const x = p % w, y = (p - x) / w;
    if (x < minX[y]) minX[y] = x;
    if (x > maxX[y]) maxX[y] = x;
  }
  const pts: Pt[] = [];
  for (let y = 0; y < h; y++) if (maxX[y] >= 0) pts.push({ x: minX[y], y }, { x: maxX[y], y });
  const hull = convexHull(pts);
  const pick = (f: (p: Pt) => number) => hull.reduce((a, b) => (f(b) > f(a) ? b : a));
  return [pick((p) => -p.x - p.y), pick((p) => p.x - p.y), pick((p) => p.x + p.y), pick((p) => p.y - p.x)];
}

// ---------------------------------------------------------------------------------------------
// 2. Grid lines in the rectified board

/** Rectified grayscale board: RECT x RECT, plus the homography rect -> working image. */
function rectify(img: RGBAImage, quad: Pt[]): { gray: Float32Array; H: Mat3 } {
  const H = fitHomography([{ x: 0, y: 0 }, { x: RECT, y: 0 }, { x: RECT, y: RECT }, { x: 0, y: RECT }], quad);
  const gray = new Float32Array(RECT * RECT);
  for (let v = 0; v < RECT; v++) {
    for (let u = 0; u < RECT; u++) {
      const p = applyH(H, { x: u + 0.5, y: v + 0.5 });
      gray[v * RECT + u] = grayAt(img, p.x, p.y);
    }
  }
  return { gray, H };
}

/**
 * Thin dark line response: how much darker a pixel is than BOTH neighbours `d` away across
 * the line direction. Stone edges (dark on one side only) score ~0.
 */
function lineResponse(gray: Float32Array, vertical: boolean, d = 3): Float32Array {
  const out = new Float32Array(RECT * RECT);
  for (let y = d; y < RECT - d; y++) {
    for (let x = d; x < RECT - d; x++) {
      const i = y * RECT + x;
      const step = vertical ? 1 : RECT;
      const r = Math.min(gray[i - d * step], gray[i + d * step]) - gray[i];
      out[i] = r > 0 ? r : 0;
    }
  }
  return out;
}

function profile(resp: Float32Array, vertical: boolean): Float32Array {
  const p = new Float32Array(RECT);
  for (let y = 0; y < RECT; y++)
    for (let x = 0; x < RECT; x++) p[vertical ? x : y] += resp[y * RECT + x];
  const s = new Float32Array(RECT);
  for (let i = 1; i < RECT - 1; i++) s[i] = (p[i - 1] + 2 * p[i] + p[i + 1]) / 4;
  return s;
}

function sampleProfile(p: Float32Array, x: number): number {
  const i = Math.floor(x);
  if (i < 0 || i >= RECT - 1) return 0;
  const f = x - i;
  return p[i] * (1 - f) + p[i + 1] * f;
}

interface AxisFit {
  start: number;
  spacing: number;
  score: number;
}

/**
 * Best evenly spaced set of n lines: strong at the lines, weak halfway between them.
 * `pickingSize`: other sizes are being tried too, so penalise lines continuing beyond the fit.
 * When the size is given there's no need, and coordinate labels one spacing out (as on a
 * screen) would push the fit off the grid; the outline may then be looser, so allow a wider
 * range of spacings.
 */
function fitAxis(p: Float32Array, n: number, pickingSize = true): AxisFit {
  let best: AxisFit = { start: 0, spacing: 0, score: -Infinity };
  const mean = p.reduce((a, b) => a + b, 0) / RECT || 1;
  for (let spacing = RECT / (n + (pickingSize ? 4 : 8)); spacing <= RECT / (n - 1); spacing += 0.5) {
    for (let start = 2; start + (n - 1) * spacing < RECT - 2; start += 1) {
      let on = 0, off = 0;
      for (let i = 0; i < n; i++) on += sampleProfile(p, start + i * spacing);
      for (let i = 0; i < n - 1; i++) off += sampleProfile(p, start + (i + 0.5) * spacing);
      // Lines continuing beyond the fit mean it's a subset of a bigger grid (e.g. 9 of a
      // 13x13 board's lines, which otherwise scores as well per line as the full 13).
      let beyond = 0;
      if (pickingSize) for (const pos of [start - spacing, start + n * spacing]) beyond += sampleProfile(p, pos);
      const score = (on / n - off / (n - 1) - beyond / 2) / mean;
      if (score > best.score) best = { start, spacing, score };
    }
  }
  return best;
}

/**
 * Refines one line by trying small offsets at each end and keeping the straight segment with
 * the strongest response. `along` spans the perpendicular grid extent.
 */
function refineLine(resp: Float32Array, vertical: boolean, pos: number, along: [number, number], radius: number): [number, number] {
  let best: [number, number] = [pos, pos];
  let bestScore = -1;
  const [a0, a1] = along;
  const steps = Math.ceil(a1 - a0);
  for (let da = -radius; da <= radius; da++) {
    for (let db = -radius; db <= radius; db++) {
      let s = 0;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const c = Math.round(pos + da + (db - da) * t);
        const a = Math.round(a0 + (a1 - a0) * t);
        if (c < 0 || c >= RECT || a < 0 || a >= RECT) continue;
        s += vertical ? resp[a * RECT + c] : resp[c * RECT + a];
      }
      if (s > bestScore) {
        bestScore = s;
        best = [pos + da, pos + db];
      }
    }
  }
  return best;
}

/** Mean response along the segment from `a0` to `a1` of the line at `pos` (±1 px across). */
function segmentResponse(resp: Float32Array, vertical: boolean, pos: number, a0: number, a1: number): number {
  let sum = 0, count = 0;
  for (let a = Math.max(0, Math.round(a0)); a <= Math.min(RECT - 1, Math.round(a1)); a++) {
    let m = 0;
    for (let d = -1; d <= 1; d++) {
      const c = Math.round(pos) + d;
      if (c < 0 || c >= RECT) continue;
      m = Math.max(m, vertical ? resp[a * RECT + c] : resp[c * RECT + a]);
    }
    sum += m;
    count++;
  }
  return count ? sum / count : 0;
}

/**
 * The 1D fits can slip by a whole spacing onto a board edge, which is straight and parallel to
 * the grid lines (common when the outer row is hidden under stones). Grid lines of one family
 * run exactly between the outermost lines of the other, while nothing crosses the margin, so
 * try shifting each axis by one spacing and keep the placement whose lines are best covered.
 */
function bestShift(rv: Float32Array, rh: Float32Array, n: number, fx: AxisFit, fy: AxisFit): { fx: AxisFit; fy: AxisFit; coverage: number } {
  let best = { fx, fy }, bestScore = -Infinity;
  for (const sx of [-1, 0, 1]) {
    for (const sy of [-1, 0, 1]) {
      const x0 = fx.start + sx * fx.spacing, y0 = fy.start + sy * fy.spacing;
      const x1 = x0 + (n - 1) * fx.spacing, y1 = y0 + (n - 1) * fy.spacing;
      if (x0 < 0 || y0 < 0 || x1 >= RECT || y1 >= RECT) continue;
      let score = 0;
      for (let i = 0; i < n; i++) {
        score += segmentResponse(rv, true, x0 + i * fx.spacing, y0, y1);
        score += segmentResponse(rh, false, y0 + i * fy.spacing, x0, x1);
      }
      if (score > bestScore) {
        bestScore = score;
        best = { fx: { ...fx, start: x0 }, fy: { ...fy, start: y0 } };
      }
    }
  }
  // Mean line response per grid line: comparable between fits, used to pick the better quad.
  return { ...best, coverage: bestScore / (2 * n) };
}

function intersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): Pt {
  const d = (p1.x - p2.x) * (p3.y - p4.y) - (p1.y - p2.y) * (p3.x - p4.x);
  const a = p1.x * p2.y - p1.y * p2.x, b = p3.x * p4.y - p3.y * p4.x;
  return { x: (a * (p3.x - p4.x) - (p1.x - p2.x) * b) / d, y: (a * (p3.y - p4.y) - (p1.y - p2.y) * b) / d };
}

export interface Detection {
  grid: GridFit;
  /** Rough board outline in original pixels (debugging). */
  quad: Pt[];
}

export function detectGrid(img: RGBAImage, sizes = BOARD_SIZES): Detection | null {
  const work = downscale(img, WORK_SIDE);
  // Two ways to find roughly where the board is; each fails on some photos (lines: a grainy
  // table out-votes faint grid lines; colour: a wooden table or a board filling the frame).
  // Fit the grid inside each and keep the fit whose lines the photo supports best.
  const quads: Pt[][] = [];
  // The line-based quad hugs the detected grid lines, so widen it: the outermost lines may have
  // been missed under stones, and the size check needs to see a spacing beyond the grid.
  const lines = lineQuads(work.img);
  for (const q of lines.quads) quads.push(expandQuad(q, 0.15));
  // A run of more lines than a 9×9 board can show rules it out (unless the user chose 9×9).
  const possible = sizes.filter((n) => n >= lines.minLines - 2);
  if (lines.minLines > MAX_LINES_9 && sizes.length > 1 && possible.length) sizes = possible;
  const wood = boardQuad(work.img);
  if (wood) quads.push(wood);
  let best: { det: Detection; coverage: number } | null = null;
  for (const quad of quads) {
    const fit = fitInQuad(work, quad, sizes);
    if (fit && (!best || fit.coverage > best.coverage)) best = fit;
  }
  return best?.det ?? null;
}

/** Fits the grid inside a rough quad (working-image pixels). */
function fitInQuad(work: Work, quad: Pt[], sizes: number[]): { det: Detection; coverage: number } | null {
  const { gray, H: rectToWork } = rectify(work.img, quad);
  const rv = lineResponse(gray, true), rh = lineResponse(gray, false);
  const pv = profile(rv, true), ph = profile(rh, false);

  let best: { n: number; fx: AxisFit; fy: AxisFit } | null = null;
  for (const n of sizes) {
    const fx = fitAxis(pv, n, sizes.length > 1), fy = fitAxis(ph, n, sizes.length > 1);
    if (!best || fx.score + fy.score > best.fx.score + best.fy.score) best = { n, fx, fy };
  }
  if (!best) return null;
  const { n } = best;
  const { fx, fy, coverage } = bestShift(rv, rh, n, best.fx, best.fy);

  const xs = Array.from({ length: n }, (_, i) => fx.start + i * fx.spacing);
  const ys = Array.from({ length: n }, (_, i) => fy.start + i * fy.spacing);
  const radiusX = Math.max(2, Math.round(fx.spacing * 0.2)), radiusY = Math.max(2, Math.round(fy.spacing * 0.2));
  const vLines = xs.map((x) => refineLine(rv, true, x, [ys[0], ys[n - 1]], radiusX));
  const hLines = ys.map((y) => refineLine(rh, false, y, [xs[0], xs[n - 1]], radiusY));

  const src: Pt[] = [], dst: Pt[] = [];
  for (let j = 0; j < n; j++) {
    const [ha, hb] = hLines[j];
    for (let i = 0; i < n; i++) {
      const [va, vb] = vLines[i];
      const p = intersect({ x: va, y: ys[0] }, { x: vb, y: ys[n - 1] }, { x: xs[0], y: ha }, { x: xs[n - 1], y: hb });
      const w = applyH(rectToWork, p);
      src.push({ x: i, y: j });
      dst.push({ x: w.x * work.scale, y: w.y * work.scale });
    }
  }
  // Fit, then refit without points far from the consensus (e.g. lines hidden under stones).
  let H = fitHomography(src, dst);
  for (let pass = 0; pass < 2; pass++) {
    const cell = Math.hypot(...sub(applyH(H, { x: 1, y: (n - 1) / 2 }), applyH(H, { x: 0, y: (n - 1) / 2 })));
    const weights = src.map((s, k) => {
      const p = applyH(H, s);
      return Math.hypot(p.x - dst[k].x, p.y - dst[k].y) < cell * 0.2 ? 1 : 0;
    });
    if (weights.filter((w) => w).length < 8) break;
    H = fitHomography(src, dst, weights);
  }
  // A photo to be scored shows the whole grid, so a fit with a corner outside it is wrong (and its
  // drag handles would be off screen).
  const w = work.img.width * work.scale, h = work.img.height * work.scale;
  if (gridCorners({ size: n, H }).some((c) => c.x < 0 || c.y < 0 || c.x > w || c.y > h)) return null;
  return { det: { grid: { size: n, H }, quad: quad.map((p) => ({ x: p.x * work.scale, y: p.y * work.scale })) }, coverage };
}

function sub(a: Pt, b: Pt): [number, number] {
  return [a.x - b.x, a.y - b.y];
}

// ---------------------------------------------------------------------------------------------
// 4. Stone classification

export interface Classification {
  stones: Stone[];
  /** 0..1 per point; low means the call was close and worth highlighting. */
  confidence: number[];
}

interface Feat {
  l: number; // median lightness 0..255
  /**
   * Median warmth, red minus blue (-255..255). Wood is orange, white stones are neutral or
   * slightly blue. Unlike saturation, it keeps that sign, and it doesn't fade where glare
   * brightens the wood (a lit patch of empty board was read as white stones).
   */
  w: number;
}

function median(a: number[]): number {
  const s = a.slice().sort((x, y) => x - y);
  return s[s.length >> 1] ?? 0;
}

/** Features of a disc at each intersection, measured in the working image. */
function pointFeatures(img: RGBAImage, grid: GridFit, scale: number): Feat[] {
  const n = grid.size;
  const feats: Feat[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const c = applyH(grid.H, { x: i, y: j });
      const right = applyH(grid.H, { x: i + 0.5, y: j });
      const down = applyH(grid.H, { x: i, y: j + 0.5 });
      // Ellipse axes: ~0.3 of a cell in each grid direction.
      const ax = sub(right, c).map((v) => (v * 0.6) / scale);
      const ay = sub(down, c).map((v) => (v * 0.6) / scale);
      const cx = c.x / scale, cy = c.y / scale;
      const ls: number[] = [], ws: number[] = [];
      const K = 7;
      for (let u = -K; u <= K; u++) {
        for (let v = -K; v <= K; v++) {
          if (u * u + v * v > K * K) continue;
          const x = Math.round(cx + (ax[0] * u + ay[0] * v) / K);
          const y = Math.round(cy + (ax[1] * u + ay[1] * v) / K);
          if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
          const k = (y * img.width + x) * 4;
          const [, , val] = hsv(img.data[k], img.data[k + 1], img.data[k + 2]);
          ls.push(val * 255);
          ws.push(img.data[k] - img.data[k + 2]);
        }
      }
      feats.push({ l: median(ls), w: median(ws) });
    }
  }
  return feats;
}

export function classify(img: RGBAImage, grid: GridFit): Classification {
  const work = downscale(img, WORK_SIDE);
  const feats = pointFeatures(work.img, grid, work.scale);

  // k-means into black / empty / white, seeded from the extremes.
  const byL = feats.slice().sort((a, b) => a.l - b.l);
  const centres: Feat[] = [
    byL[0],
    { l: median(feats.map((f) => f.l)), w: Math.max(...feats.map((f) => f.w)) },
    feats.reduce((a, b) => (b.l - b.w > a.l - a.w ? b : a)),
  ].map((f) => ({ ...f }));
  const dist = (f: Feat, c: Feat) => Math.hypot(f.l - c.l, (f.w - c.w) * 1.5);
  let assign = new Array<number>(feats.length).fill(1);
  for (let iter = 0; iter < 20; iter++) {
    assign = feats.map((f) => {
      let k = 0;
      for (let c = 1; c < 3; c++) if (dist(f, centres[c]) < dist(f, centres[k])) k = c;
      return k;
    });
    for (let c = 0; c < 3; c++) {
      const members = feats.filter((_, i) => assign[i] === c);
      if (members.length) centres[c] = { l: median(members.map((f) => f.l)), w: median(members.map((f) => f.w)) };
    }
  }

  // Sanity: a "black" cluster must be clearly darker than the board, a "white" cluster clearly
  // less warm (handles boards with no stones of one colour).
  const board = centres[1];
  const blackOk = centres[0].l < board.l - 60;
  const whiteOk = centres[2].w < board.w - 20 && centres[2].l > centres[0].l + 60;

  const stones: Stone[] = [];
  const confidence: number[] = [];
  feats.forEach((f, i) => {
    let k = assign[i];
    if ((k === 0 && !blackOk) || (k === 2 && !whiteOk)) k = 1;
    stones.push(k === 0 ? BLACK : k === 2 ? WHITE : EMPTY);
    const ds = centres.map((c) => dist(f, c)).sort((a, b) => a - b);
    confidence.push(Math.min(1, (ds[1] - ds[0]) / (ds[1] + 1e-6)));
  });
  return { stones, confidence };
}

/** Inverse mapping helper for the UI: image pixel -> nearest grid point index, or -1. */
export function pointAt(grid: GridFit, p: Pt): number {
  const g = applyH(invert3(grid.H), p);
  const x = Math.round(g.x), y = Math.round(g.y);
  if (x < 0 || y < 0 || x >= grid.size || y >= grid.size) return -1;
  if (Math.hypot(g.x - x, g.y - y) > 0.6) return -1;
  return y * grid.size + x;
}
