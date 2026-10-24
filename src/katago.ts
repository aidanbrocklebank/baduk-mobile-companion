// KataGo ownership estimate via onnxruntime-web, used to suggest dead stones.
//
// Input encoding follows KataGo's python/katago/game/features.py (model version >= 10), minus
// move history, ladder and pass-alive-area planes, which we leave at zero. On finished games that
// simplification made no visible difference to ownership (see model-build/check_onnx.py).

import * as ort from "onnxruntime-web";
import { BLACK, EMPTY, WHITE, groupAt, type Board, type Color } from "./board";

const NUM_BIN = 22;
const NUM_GLOBAL = 19;

let sessionPromise: Promise<ort.InferenceSession> | null = null;

export function loadModel(model: string | Uint8Array): Promise<ort.InferenceSession> {
  if (!sessionPromise) {
    if (typeof window !== "undefined") ort.env.wasm.proxy = true; // keep inference off the UI thread
    sessionPromise = (typeof model === "string"
      ? ort.InferenceSession.create(model, { executionProviders: ["wasm"] })
      : ort.InferenceSession.create(model, { executionProviders: ["wasm"] }));
    sessionPromise.catch(() => (sessionPromise = null));
  }
  return sessionPromise;
}

function liberties(board: Board): number[] {
  const libs = new Array<number>(board.stones.length).fill(0);
  const done = new Array<boolean>(board.stones.length).fill(false);
  for (let i = 0; i < board.stones.length; i++) {
    if (board.stones[i] === EMPTY || done[i]) continue;
    const g = groupAt(board, i)!;
    for (const p of g.points) {
      libs[p] = g.liberties;
      done[p] = true;
    }
  }
  return libs;
}

/** Komi parity "wave" feature for area scoring (global input 18). */
function komiWave(size: number, selfKomi: number): number {
  const drawableKomisAreEven = size % 2 === 0;
  const komiFloor = drawableKomisAreEven
    ? Math.floor(selfKomi / 2) * 2
    : Math.floor((selfKomi - 1) / 2) * 2 + 1;
  const delta = Math.min(2, Math.max(0, selfKomi - komiFloor));
  return delta < 0.5 ? delta : delta < 1.5 ? 1 - delta : delta - 2;
}

/** Maps (x, y) through one of the 8 board symmetries, same convention as KataGo. */
function symXY(size: number, x: number, y: number, sym: number): [number, number] {
  if (sym & 4) [x, y] = [y, x];
  if (sym & 2) x = size - 1 - x;
  if (sym & 1) y = size - 1 - y;
  return [x, y];
}

function encode(board: Board, pla: Color, komi: number, sym: number, bin: Float32Array, glob: Float32Array) {
  const { size } = board;
  const area = size * size;
  const libs = liberties(board);
  const opp = pla === BLACK ? WHITE : BLACK;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const [sx, sy] = symXY(size, x, y, sym);
      const pos = sy * size + sx;
      bin[0 * area + pos] = 1;
      const s = board.stones[i];
      if (s === pla) bin[1 * area + pos] = 1;
      else if (s === opp) bin[2 * area + pos] = 1;
      if (s !== EMPTY && libs[i] >= 1 && libs[i] <= 3) bin[(2 + libs[i]) * area + pos] = 1;
    }
  }
  const bound = area + 1;
  const selfKomi = Math.max(-bound, Math.min(bound, pla === WHITE ? komi : -komi));
  glob[5] = selfKomi / 20;
  glob[18] = komiWave(size, selfKomi);
}

export interface Ownership {
  /** Per point, -1 (white) .. +1 (black). */
  ownership: number[];
  /** Predicted black lead in points. */
  blackLead: number;
}

/**
 * Runs the net from both players' perspectives (optionally under extra symmetries) and averages.
 * One orientation by default: on the samples, 8 symmetries gave identical dead-stone calls at
 * ~6x the cost (see TECH.md).
 */
export async function estimateOwnership(session: ort.InferenceSession, board: Board, komi: number, symmetries?: number[]): Promise<Ownership> {
  const { size } = board;
  const area = size * size;
  const syms = symmetries ?? [0];
  const items: { pla: Color; sym: number }[] = [];
  for (const pla of [BLACK, WHITE] as Color[]) for (const sym of syms) items.push({ pla, sym });

  const n = items.length;
  const bin = new Float32Array(n * NUM_BIN * area);
  const glob = new Float32Array(n * NUM_GLOBAL);
  items.forEach((it, b) =>
    encode(board, it.pla, komi, it.sym,
      bin.subarray(b * NUM_BIN * area, (b + 1) * NUM_BIN * area),
      glob.subarray(b * NUM_GLOBAL, (b + 1) * NUM_GLOBAL)));

  const out = await session.run({
    bin_input: new ort.Tensor("float32", bin, [n, NUM_BIN, size, size]),
    global_input: new ort.Tensor("float32", glob, [n, NUM_GLOBAL]),
  });
  const own = out.ownership.data as Float32Array;
  const lead = out.lead.data as Float32Array;

  const ownership = new Array<number>(area).fill(0);
  let blackLead = 0;
  items.forEach((it, b) => {
    const sign = it.pla === BLACK ? 1 : -1;
    blackLead += sign * lead[b];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const [sx, sy] = symXY(size, x, y, it.sym);
        ownership[y * size + x] += sign * own[b * area + sy * size + sx];
      }
    }
  });
  return { ownership: ownership.map((v) => v / n), blackLead: blackLead / n };
}

/**
 * Suggests dead stones: a group is dead when its average ownership clearly belongs to the
 * opponent. Seki stones sit near 0 and so stay alive.
 */
export function suggestDead(board: Board, ownership: number[], threshold = 0.4): boolean[] {
  const dead = new Array<boolean>(board.stones.length).fill(false);
  const done = new Array<boolean>(board.stones.length).fill(false);
  for (let i = 0; i < board.stones.length; i++) {
    if (board.stones[i] === EMPTY || done[i]) continue;
    const g = groupAt(board, i)!;
    const sign = g.color === BLACK ? 1 : -1;
    const mean = g.points.reduce((a, p) => a + ownership[p], 0) / g.points.length;
    for (const p of g.points) {
      done[p] = true;
      dead[p] = mean * sign < -threshold;
    }
  }
  return dead;
}
