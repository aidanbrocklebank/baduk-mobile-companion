// SVG rendering of the logical board: stones, dead marks, counted area, uncertain reads.

import { BLACK, EMPTY, type Board, type Stone } from "./board";

const NS = "http://www.w3.org/2000/svg";
const CELL = 40;

export interface DiagramState {
  board: Board;
  dead: boolean[];
  /** Who each point counts for (from scoreArea), or null to hide. */
  area: Stone[] | null;
  /** Points whose photo read was uncertain. */
  uncertain: boolean[];
}

function el<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

function starPoints(size: number): number[] {
  if (size === 9) return [2, 4, 6];
  if (size === 13) return [3, 6, 9];
  if (size === 19) return [3, 9, 15];
  return [];
}

export function renderDiagram(svg: SVGSVGElement, s: DiagramState) {
  const { size, stones } = s.board;
  const extent = (size + 1) * CELL;
  svg.setAttribute("viewBox", `0 0 ${extent} ${extent}`);
  svg.replaceChildren();
  const at = (i: number) => (i + 1) * CELL;

  svg.append(el("rect", { x: 0, y: 0, width: extent, height: extent, class: "d-board" }));
  for (let i = 0; i < size; i++) {
    svg.append(el("line", { x1: at(0), y1: at(i), x2: at(size - 1), y2: at(i), class: "d-line" }));
    svg.append(el("line", { x1: at(i), y1: at(0), x2: at(i), y2: at(size - 1), class: "d-line" }));
  }
  const stars = starPoints(size);
  for (const x of stars) for (const y of stars) {
    if (size === 9 && (x === 4) !== (y === 4)) continue;
    svg.append(el("circle", { cx: at(x), cy: at(y), r: 3.5, class: "d-star" }));
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const cx = at(x), cy = at(y);
      const st = stones[i];
      if (st !== EMPTY) {
        const cls = st === BLACK ? "d-black" : "d-white";
        svg.append(el("circle", { cx, cy, r: CELL * 0.47, class: `${cls}${s.dead[i] ? " d-dead" : ""}` }));
      }
      const owner = s.area?.[i] ?? EMPTY;
      if (owner !== EMPTY && (st === EMPTY || s.dead[i])) {
        const r = CELL * 0.16;
        svg.append(el("rect", { x: cx - r, y: cy - r, width: 2 * r, height: 2 * r, class: owner === BLACK ? "d-terr-b" : "d-terr-w" }));
      }
      if (s.uncertain[i]) {
        svg.append(el("circle", { cx, cy, r: CELL * 0.5, class: "d-uncertain" }));
      }
    }
  }
}

/** Board point under a pointer event, or -1. */
export function pointFromEvent(svg: SVGSVGElement, size: number, ev: MouseEvent): number {
  const rect = svg.getBoundingClientRect();
  const extent = (size + 1) * CELL;
  const gx = ((ev.clientX - rect.left) / rect.width) * extent / CELL - 1;
  const gy = ((ev.clientY - rect.top) / rect.height) * extent / CELL - 1;
  const x = Math.round(gx), y = Math.round(gy);
  if (x < 0 || y < 0 || x >= size || y >= size) return -1;
  return y * size + x;
}
