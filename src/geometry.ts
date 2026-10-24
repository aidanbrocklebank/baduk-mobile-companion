// Small linear-algebra helpers: 3x3 matrices and homographies.

export interface Pt {
  x: number;
  y: number;
}

/** Row-major 3x3 matrix. */
export type Mat3 = number[];

export function mul3(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) out[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return out;
}

export function invert3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det,
  ];
}

export function applyH(H: Mat3, p: Pt): Pt {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / w, y: (H[3] * p.x + H[4] * p.y + H[5]) / w };
}

/** Solves Ax = b in place by Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    [b[col], b[piv]] = [b[piv], b[col]];
    for (let r = col + 1; r < n; r++) {
      const f = A[r][col] / A[col][col];
      for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
      b[r] -= f * b[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < n; c++) s -= A[r][c] * x[c];
    x[r] = s / A[r][r];
  }
  return x;
}

/** Hartley normalisation: centre the points and scale their mean distance to sqrt(2). */
function normaliser(pts: Pt[]): Mat3 {
  const mx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
  const my = pts.reduce((a, p) => a + p.y, 0) / pts.length;
  const d = pts.reduce((a, p) => a + Math.hypot(p.x - mx, p.y - my), 0) / pts.length || 1;
  const s = Math.SQRT2 / d;
  return [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
}

/** Least-squares homography mapping src[k] -> dst[k] (needs >= 4 points). */
export function fitHomography(src: Pt[], dst: Pt[], weights?: number[]): Mat3 {
  const Ts = normaliser(src), Td = normaliser(dst);
  const ATA = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  const ATb = new Array<number>(8).fill(0);
  for (let k = 0; k < src.length; k++) {
    const w = weights ? weights[k] : 1;
    if (w <= 0) continue;
    const s = applyH(Ts, src[k]), d = applyH(Td, dst[k]);
    const rows: [number[], number][] = [
      [[s.x, s.y, 1, 0, 0, 0, -d.x * s.x, -d.x * s.y], d.x],
      [[0, 0, 0, s.x, s.y, 1, -d.y * s.x, -d.y * s.y], d.y],
    ];
    for (const [row, rhs] of rows) {
      for (let i = 0; i < 8; i++) {
        ATb[i] += w * row[i] * rhs;
        for (let j = 0; j < 8; j++) ATA[i][j] += w * row[i] * row[j];
      }
    }
  }
  const h = solve(ATA, ATb);
  const Hn: Mat3 = [...h, 1];
  return mul3(invert3(Td), mul3(Hn, Ts));
}
