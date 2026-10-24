// Runs the app's KataGo encoding + dead-stone suggestion on each sample's ground truth.
//   npx tsx tools/check-katago.ts
import { readFileSync, readdirSync } from "node:fs";
import { BLACK, EMPTY, WHITE, scoreArea, type Board, type Stone } from "../src/board";
import { estimateOwnership, loadModel, suggestDead } from "../src/katago";

const session = await loadModel(new Uint8Array(readFileSync("public/models/katago.onnx")));
for (const f of readdirSync("samples").filter((f) => f.endsWith(".txt")).sort()) {
  const rows = readFileSync(`samples/${f}`, "utf8").trim().split(/\r?\n/).map((r) => r.trim());
  const size = rows.length;
  const stones = rows.join("").split("").map((c) => (c === "B" ? BLACK : c === "W" ? WHITE : EMPTY)) as Stone[];
  const board: Board = { size, stones };
  const t0 = performance.now();
  const own = await estimateOwnership(session, board, 7.5);
  const dead = suggestDead(board, own.ownership);
  const score = scoreArea(board, dead, 7.5);
  console.log(`${f}: ${(performance.now() - t0).toFixed(0)} ms, KataGo lead B${own.blackLead >= 0 ? "+" : ""}${own.blackLead.toFixed(1)}, ` +
    `count B ${score.black} W ${score.white} => ${score.margin > 0 ? "B" : "W"}+${Math.abs(score.margin)}`);
  for (let y = 0; y < size; y++) {
    const r = rows[y].split("").map((c, x) => (dead[y * size + x] ? c.toLowerCase() : c)).join("");
    const o = own.ownership.slice(y * size, (y + 1) * size).map((v) => (v * 10).toFixed(0).padStart(3)).join("");
    console.log(`   ${r}  ${o}`);
  }
}
