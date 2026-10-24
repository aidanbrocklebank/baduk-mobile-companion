# Go Photo Scorer

Photograph a finished Go game on a physical board. The app reads the stones, has KataGo suggest
which groups are dead, and counts the result with Chinese (area) scoring.

Everything runs in the browser. The KataGo network runs locally through onnxruntime-web, so no
server is needed beyond the static files.

## Setup

```bash
npm install
```

### Build the KataGo model (one-off)

The app loads `public/models/katago.onnx`, which is generated and not committed (115 MB).

```bash
cd model-build
python -m venv .venv
.venv/Scripts/python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
.venv/Scripts/python -m pip install onnx onnxruntime numpy
git clone --depth 1 --filter=blob:none --sparse https://github.com/lightvector/KataGo.git katago-src
git -C katago-src sparse-checkout set python
# download a b18c384nbt network zip from https://katagotraining.org/networks/ into dl/ and unzip it
.venv/Scripts/python export_onnx.py dl/<network>/model.ckpt ../public/models/katago.onnx
.venv/Scripts/python check_onnx.py   # prints an ownership map for a test position
```

## Running

```bash
npm run dev        # http://localhost:5173, also reachable from a phone on the same network
npm run build      # static site in dist/
```

On the phone, open `http://<pc-ip>:5173`. **Photo** opens the camera and **Gallery** picks an
existing picture. The first analysis downloads the model (115 MB), after which the browser
caches it.

## Using it

Set the komi at the top. The board size is detected, but you can override it there too. Then
take a photo from roughly above the board, with the whole grid in frame. Scoring runs in three
steps:

1. **Stones**: check the red grid on the photo. If it's off, drag the four corner handles onto
   the corner intersections. On the board below, tap a point to cycle empty → black → white.
   Red dashed rings mark points that were hard to read.
2. **Dead stones**: KataGo's suggested dead stones are shown faded. Tap a group to mark it dead
   or alive. **Reset** goes back to KataGo's suggestions.
3. **Score**: Chinese area scoring (stones + surrounded empty points) plus komi. Small squares
   show the area each side counts.

The score only appears once you confirm the dead stones. You can go back to any earlier step.
Changing the stones discards the dead-stone marks and asks KataGo again.

## Testing against sample photos

```bash
npm run samples                 # detects + reads every samples/*.jpg, compares to samples/*.txt,
                                # writes overlay images to out/
npx tsx tools/check-katago.ts   # dead-stone suggestions + score for each sample's ground truth
```
