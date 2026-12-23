# Go Mobile Companion

> [!NOTE]
> This repository was entirely created with Claude Code.

This webapp is a helpful companion for playing go (baduk) over the board. It's primary feature is to analyse a photograph of a board and tell you the score, but it also has a chess-style clock for keeping time.

The scoring is assisted by KataGo, which runs locally in the browser, to give a fairly accurate guess as to which groups are dead. It then tells you the score based on area (e.g. Chinese rules) with an adjustable komi for white.

**Try it:** https://aidanbrocklebank.github.io/baduk-mobile-companion/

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
npm run dev        # http://localhost:5173/baduk-mobile-companion/, also reachable from a phone on the same network
npm run build      # static site in dist/
```

On the phone, open `http://<pc-ip>:5173/baduk-mobile-companion/`. The first analysis downloads the model (115 MB),
after which the browser caches it.

## Hosting

Every push to `main` builds the site and deploys it to GitHub Pages
(`.github/workflows/pages.yml`). The model is too big for git, so the workflow downloads it from
the `katago-model-v1` release. To publish it (once, or under a new tag for a new model, updating
`MODEL_RELEASE` in the workflow to match):

```bash
gh release create katago-model-v1 public/models/katago.onnx --title "KataGo model" --notes-file public/models/KATAGO-NETWORK-LICENSE.txt
```

## Android app

The app also builds as an Android APK (Capacitor). The APK bundles everything, including the
KataGo model, so it works offline and doesn't need the PC.

Requirements: the Android SDK (`android/local.properties` points `sdk.dir` at it, and is
gitignored) and JDK 21. Set `JAVA_HOME` to a JDK 21 before building.

```powershell
npm run apk        # -> android/app/build/outputs/apk/debug/app-debug.apk
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

## Usage

Set the komi at the top. The board size is detected, but you can override it there too. Then
press **Camera** or **Gallery**. The app reads the board and opens at step 2:

1. **Stones**: the photo with the fitted grid. If the grid is off, drag the corner handles onto
   the corner intersections. Tap a point on the board to cycle its stone colour. Red dashed
   rings mark points that were hard to read. Press **Confirm stones** when done.
2. **Dead stones**: KataGo's suggested dead stones are shown faded. Tap a group to mark it dead
   or alive. **Refresh** goes back to KataGo's suggestions. Press **Confirm groups** to score.
3. **Score**: Chinese area scoring (stones + surrounded empty points) plus komi. Small squares
   show the area each side counts. **Add names** lets you enter the Black and White players.

You can jump back and forth between any steps you've already reached. Changing the stones means
the dead stones must be confirmed again. **Exit** returns to the start screen.

Every board that reaches the score step is saved on the device. **History**, at the bottom of the
start screen, lists them newest first, each with a small picture of the scored board, the date and
time, and the player names if you added them. Tap one to reopen its score page; you can step back
to fix the stones or dead stones, and the saved game is updated when you reach the score again.
Press and hold an entry to delete it from the history (you are asked to confirm first).

### Go Clock

**Go Clock** on the start screen opens the clock settings: main time and byo-yomi, each in
minutes and seconds (default 10 minutes and 30 seconds), and the number of byo-yomi periods
(default 0, which means one). Both players always get the same. Once a player's main time runs
out, they get the byo-yomi time for each move, refilled after every move; 0 means none. If a move
takes longer than that, the next period starts; after the last one, the player is out of time. The
last settings are remembered.

Put the phone between the players. Each half of the screen is one player's clock, with the far
half shown upside down. To start, the player who moves second (White) taps their half, which
starts Black's clock. After that, tap your own half when you've played to start your opponent's
clock. The strip in the middle has **Fullscreen** (hides the phone's status and navigation bars) and
**Pause** on the right. On the left, while the clock runs, is **End game**: it pauses and asks
whether the game is complete, and **Yes** ends it (**No** leaves it paused). While paused or
over, the left side has **✕** to leave (asks first if a game is in progress) and **Reset** (asks
first) instead. When the game ends, by End game or by someone running out of time, each half
shows that player's total time used, e.g. "total time: 23m 41s".

The phone says "byo-yomi" out loud whenever a player's main time runs out and whenever a new
byo-yomi period starts. It uses the phone's text-to-speech at media volume, in a Japanese voice
if one is installed, otherwise English. Tap outside a question box to cancel it. A clock that runs out
turns red and says "out of time". The screen stays on while the clock is open.

## Testing against sample photos

```bash
npm run samples                 # detects + reads every samples/*.jpg, compares to samples/*.txt,
                                # writes overlay images to out/
npx tsx tools/check-katago.ts   # dead-stone suggestions + score for each sample's ground truth
```

## Credits and licence

The dead-stone suggestions come from [KataGo](https://github.com/lightvector/KataGo) by David J Wu
(lightvector). The app uses one of the networks from
[KataGo's distributed training run](https://katagotraining.org/), converted to ONNX. The network
is covered by the [KataGo Neural Network License](https://katagotraining.org/network_license/),
which ships next to the model as
[`models/KATAGO-NETWORK-LICENSE.txt`](public/models/KATAGO-NETWORK-LICENSE.txt).

Everything else in this repo is under the [MIT licence](LICENSE).
