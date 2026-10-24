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

1. Photograph the board from roughly above, with the whole grid in frame.
2. Check the red grid on the photo. If it's off, drag the four corner handles onto the corner
   intersections.
3. Below the photo is the board as read. Uncertain points have a red dashed ring.
   - **Fix stones**: tap a point to cycle empty → black → white.
   - **Mark dead**: tap a group to toggle it dead. KataGo's suggestions are pre-filled, and dead
     stones appear faded. **Reset to KataGo** discards your dead-stone changes.
4. The score is area scoring (stones + surrounded empty points) plus the komi you set.

## Testing against sample photos

```bash
npm run samples                 # detects + reads every samples/*.jpg, compares to samples/*.txt,
                                # writes overlay images to out/
npx tsx tools/check-katago.ts   # dead-stone suggestions + score for each sample's ground truth
```
