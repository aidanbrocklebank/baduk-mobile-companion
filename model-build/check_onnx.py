"""Sanity-check the exported ONNX model against KataGo's own Python feature encoder.

Prints the ownership map for a test position with full features (ladders, pass-alive area)
and with the simplified features the web app computes, so we can see what the
simplification costs. Run from model-build/ with the venv.
"""
import os
import sys

import numpy as np
import onnxruntime as ort

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "katago-src", "python"))
from katago.game.board import Board  # noqa: E402
from katago.game.features import Features  # noqa: E402

# Sample PXL_20260907: rows top to bottom as photographed.
POSITION = """
.WBBB.B.B
..BWWB..B
BBBWB.B..
WWWWB.BB.
.WWBBB.BB
WW.WWB.B.
.WWWWWBBB
WWBWBBBW.
WBBBBB.WW
"""

RULES = {
    "koRule": "KO_SIMPLE", "scoringRule": "SCORING_AREA", "taxRule": "TAX_NONE",
    "multiStoneSuicideLegal": False, "hasButton": False, "encorePhase": 0,
    "passWouldEndPhase": False, "whiteKomi": 7.5, "asymPowersOfTwo": 0.0,
}


class FakeConfig(dict):
    pass


def encode(rows, pla, simplified):
    size = len(rows)
    board = Board(size)
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            if ch in "BW":
                board.add_unsafe(Board.BLACK if ch == "B" else Board.WHITE, board.loc(x, y))
    feats = Features({"version": 15}, size)
    feats.version = 15
    bin_input = np.zeros((1, size * size, 22), dtype=np.float32)
    glob_input = np.zeros((1, 19), dtype=np.float32)
    opp = Board.WHITE if pla == Board.BLACK else Board.BLACK
    feats.fill_row_features(board, pla, opp, [board], [], 0, RULES, bin_input, glob_input, 0)
    if simplified:
        bin_input[:, :, 14:20] = 0.0
    return bin_input.reshape(1, size, size, 22).transpose(0, 3, 1, 2).copy(), glob_input


def main():
    model = sys.argv[1] if len(sys.argv) > 1 else "../public/models/katago.onnx"
    rows = [r for r in POSITION.strip().splitlines()]
    sess = ort.InferenceSession(model)
    for simplified in (False, True):
        owns = []
        for pla in (Board.BLACK, Board.WHITE):
            b, g = encode(rows, pla, simplified)
            own, value, lead = sess.run(None, {"bin_input": b, "global_input": g})
            sign = 1.0 if pla == Board.BLACK else -1.0  # -> +1 = black owns
            owns.append(own[0] * sign)
            print(f"simplified={simplified} pla={'B' if pla == Board.BLACK else 'W'} "
                  f"lead={lead[0]:+.1f} value={np.round(value[0], 3)}")
        own = np.mean(owns, axis=0)
        print("ownership (+ black, - white), x10:")
        for y, row in enumerate(rows):
            print("  " + row + "   " + " ".join(f"{int(round(v * 10)):+3d}" for v in own[y]))


if __name__ == "__main__":
    main()
