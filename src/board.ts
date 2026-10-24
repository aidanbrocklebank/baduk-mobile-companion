// Board model and Chinese (area) scoring.

export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;
export type Stone = typeof EMPTY | typeof BLACK | typeof WHITE;
export type Color = typeof BLACK | typeof WHITE;

/** Points are indexed row-major: i = y * size + x, with y = 0 the far edge of the photo. */
export interface Board {
  size: number;
  stones: Stone[];
}

export function emptyBoard(size: number): Board {
  return { size, stones: new Array<Stone>(size * size).fill(EMPTY) };
}

export function opponent(c: Color): Color {
  return c === BLACK ? WHITE : BLACK;
}

export function neighbors(size: number, i: number): number[] {
  const x = i % size, y = (i - x) / size;
  const out: number[] = [];
  if (x > 0) out.push(i - 1);
  if (x < size - 1) out.push(i + 1);
  if (y > 0) out.push(i - size);
  if (y < size - 1) out.push(i + size);
  return out;
}

export interface Group {
  color: Color;
  points: number[];
  liberties: number;
}

/** The connected group containing stone i, or null if i is empty. */
export function groupAt(board: Board, i: number): Group | null {
  const color = board.stones[i];
  if (color === EMPTY) return null;
  const seen = new Set([i]);
  const libs = new Set<number>();
  const stack = [i];
  while (stack.length) {
    const p = stack.pop()!;
    for (const n of neighbors(board.size, p)) {
      const s = board.stones[n];
      if (s === EMPTY) libs.add(n);
      else if (s === color && !seen.has(n)) {
        seen.add(n);
        stack.push(n);
      }
    }
  }
  return { color, points: [...seen], liberties: libs.size };
}

export interface Score {
  black: number;
  white: number; // includes komi
  komi: number;
  /** Positive = black wins by that much. */
  margin: number;
  /** Who each point counts for after removing dead stones (EMPTY = neutral / dame). */
  area: Stone[];
}

/**
 * Chinese area scoring: alive stones plus empty regions bordered by only one colour.
 * Dead stones are removed first, so their points join the surrounding region. Seki needs no
 * special handling: shared liberties touch both colours and count for nobody, while an eye
 * inside a seki group counts for its owner.
 */
export function scoreArea(board: Board, dead: boolean[], komi: number): Score {
  const { size } = board;
  const n = size * size;
  const live: Stone[] = board.stones.map((s, i) => (dead[i] ? EMPTY : s));
  const area: Stone[] = live.slice();
  const visited = new Array<boolean>(n).fill(false);

  for (let start = 0; start < n; start++) {
    if (live[start] !== EMPTY || visited[start]) continue;
    const region: number[] = [];
    let bordersBlack = false, bordersWhite = false;
    const stack = [start];
    visited[start] = true;
    while (stack.length) {
      const p = stack.pop()!;
      region.push(p);
      for (const q of neighbors(size, p)) {
        const s = live[q];
        if (s === BLACK) bordersBlack = true;
        else if (s === WHITE) bordersWhite = true;
        else if (!visited[q]) {
          visited[q] = true;
          stack.push(q);
        }
      }
    }
    const owner: Stone = bordersBlack && !bordersWhite ? BLACK : bordersWhite && !bordersBlack ? WHITE : EMPTY;
    for (const p of region) area[p] = owner;
  }

  let black = 0, white = komi;
  for (const s of area) {
    if (s === BLACK) black++;
    else if (s === WHITE) white++;
  }
  return { black, white, komi, margin: black - white, area };
}
