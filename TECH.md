# Technical notes

## Pipeline overview

photo → `detectGrid` (board quad → rectify → grid lines → homography) → `classify` (per-point
features → k-means) → editable `Board` → KataGo ownership → `suggestDead` → `scoreArea`.

## Vision (`src/vision.ts`)

**Why classical CV rather than a vision LLM or a detector:** the grid is a very strong prior,
and exact placement matters (one wrong stone changes the score). Multimodal LLMs drift by a
row or column on full boards. An object detector would need training data we don't have yet.
The classical pipeline reads all 10 samples perfectly (5 of them 13×13).

1. **Working image:** downscale to 800 px on the long side (box filter).
2. **Rough quad, two ways, keep the better.**
   - *Lines (preferred):* thin-dark-line response across x and across y, then a Hough transform per
     family (slope ±0.6, 1 px bins, top 10% of responses). Grid lines share a vanishing point, so a
     family's (position, slope) pairs lie on a line. RANSAC over pairs of peaks keeps that
     consistent set, rejecting stray lines (text, table edges). Near-duplicates are merged, and end
     lines separated by >1.8× the median gap are trimmed. The outermost lines give the grid quad,
     which is widened by 15% per side, because outer lines may be hidden under stones and the size
     check needs to see a spacing past the edge.
     *Missing lines on big boards:* rows packed with stones break up a line, so one family can
     come back short (13 vertical lines but 8 or 9 horizontal on the Nov 23 and Dec 2 photos).
     The quad then cuts the board off and a 9×9 fit wins. A board has as many lines across as
     down, so when a family's evenly spaced run (all gaps within 1.5× of each other, no misses) has
     more than 11 lines, which is the most a 9×9 grid plus both board edges can give, two
     things happen. Sizes below run−2 are dropped (unless the user chose the size), and the
     short family is also tried extended by the missing lines: all before, all after, or split.
     Coverage picks among the quads. This is limited to long runs because on 9×9 boards the
     extra quads let a fit slip onto a board edge (sample 1023), and because counting gaps in
     a run made wood grain on a table look like 13 lines (sample 0921). This handles boards on wooden tables, hands in
     frame, and boards filling the frame (the 13×13 phone photos), all of which broke the colour
     approach.
   - *Wood colour (fallback):* HSV wood mask (hue 15–55°, sat 0.12–0.85, val ≥ 0.4). Then the
     largest component and the convex hull of each row's extremes give 4 corners as extremes of
     ±x±y. This is what works when a heavily grained dark table out-votes a pale board's faint
     lines in the Hough transform (sample 0921).
   - Both are fitted (steps 3–5), and the fit with the higher *coverage* wins: the mean line
     response along its own grid lines. This roughly doubles detection time (~1 s per photo on the
     PC).
3. **Rectify** the quad to 640×640 grayscale. **Thin-dark-line filter:**
   `min(I(x−3), I(x+3)) − I(x)`, clamped ≥ 0. Because it needs both sides brighter, stone edges
   score ≈0 and only thin lines respond. Column and row sums give profiles.
4. **Axis fit:** for N in {9, 13, 19}, search start and spacing to maximise
   mean(profile at the lines) − mean(profile at the midpoints). The midpoint penalty stops a
   19×19 board being fitted as 9 lines at double spacing. A third term subtracts the response one
   spacing beyond each end. Without it, N adjacent lines of a bigger board score as well per line
   as the full grid: a real 13×13 photo was read as 9×9. Pick the N with the best combined x+y
   score. The UI's size dropdown re-runs detection restricted to one N, as a per-photo override.
5. **Shift check:** a fit can slip one spacing onto a board edge, which is straight and parallel to
   the grid, when the outer row is under stones. Shifts of −1/0/+1 spacing per axis are scored by
   the mean response of each family's lines between the other family's outermost lines. Real grid
   lines span exactly that range, and nothing crosses the margin.
6. **Per-line refinement:** each line's two endpoints move ±0.2 spacing to maximise the response
   along the segment. Intersect the lines, map back to the image, and least-squares fit the
   homography (grid coords → image). Refit twice, dropping points more than 0.2 cell from the
   consensus.
7. **Classification:** an ellipse of radius 0.3 cell around each intersection, sampled in the
   working image. Features are median V and median *warmth*, R−B. k-means with 3 clusters,
   seeded at darkest / median-L-max-warmth / max(L−warmth). Sanity checks demote the black or
   white cluster if it isn't clearly darker or less warm than the board, which covers boards
   with no stones of one colour. Warmth replaced HSV saturation. Glare on the wood drops its
   saturation into the white stones' range (Dec 2 sample: empty at S≈30–45, white at S≈11–30),
   but white stones are neutral to slightly blue (R−B ≈ −25…+20) while wood stays orange
   (R−B ≥ 24), a wide gap in every sample. Saturation can't see that sign. Line contrast inside the
   disc (an empty point has grid lines crossing it) was tried and overlaps too much. Confidence = (d2 − d1) / d2. Below 0.25 the point gets a red dashed ring in the UI.

The Node tools load JPEGs through `tools/jpeg.ts`, which applies EXIF orientation as the browser
does. Phone photos are stored sideways with an orientation tag, and ignoring it gives a rotated
board.

Known failures with no ground truth yet (in the phone's old `Pictures/Go Photo Scorer` album):
three real 9×9 photos from 10 Nov and 2 Dec get a misplaced grid. One is a pale board with a
patterned border, shifted half a cell. The other two are squashed into part of the board.

Stone height and perspective: the visible stone top sits a little "up" the image from its
intersection. Sampling at the intersection itself was fine on all samples, even the very
oblique one, so there's no offset correction yet.

## KataGo (`src/katago.ts`, `model-build/`)

- **Network:** `kata1-b18c384nbt-s9996604416-d4316597426`, the SWA weights from the checkpoint
  zip. The export wraps `Model.postprocess_output` and returns `ownership` (tanh, [N, H, W]),
  `value` (softmax) and `lead`. H and W are dynamic, so one model serves every board size.
  It uses opset 17 and the legacy (non-dynamo) exporter.
- **fp16 conversion** (`onnxconverter_common`): the default settings give a model that won't
  load (a Cast type mismatch in the gpool layers). Blocking `Cast` ran for 10+ minutes without
  finishing. It's still open (see TODO).
- **Input encoding:** we fill bin planes 0 (on board), 1 and 2 (own and opponent stones), and
  3–5 (1/2/3 liberties). Globals are 5 (selfKomi/20) and 18 (komi parity wave, area scoring).
  We leave move history, ko, ladders (14–17) and pass-alive area (18–19) at zero. On sample 1,
  `check_onnx.py` showed identical ownership with and without ladder/area planes, and the TS
  output matched Python exactly.
- **Inference:** a batch of both players to move, in a single orientation by default. Ownership
  is sign-flipped for White, then averaged. `estimateOwnership` takes optional extra symmetries.
  On all 5 samples, 1 vs 4 vs 8 symmetries gave identical dead-stone calls, with every stone at
  least 0.24 from the threshold. The cost was about 0.45 s vs 1.5 s vs 3 s in Node, so we use 1.
  In desktop Firefox, a run takes about 0.4 s with cross-origin isolation (multi-threaded wasm)
  and was about 3.3 s single-threaded with 4 symmetries.
- **Threads:** the dev and preview servers (`vite.config.ts`) send COOP/COEP headers so the page is cross-origin isolated
  and onnxruntime can use threaded wasm. That only takes effect in a secure context
  (localhost/https). Plain-http LAN access on the phone stays single-threaded.
  The hosted site gets the headers from a service worker instead (see Hosting).
- **Dead stones:** per connected chain, mean ownership × colour sign < −0.4 means dead. Seki
  stones sit near 0 and stay alive. Unsettled (mid-game) groups also stay alive, which is
  deliberate: the user marks those by hand.

## Scoring (`src/board.ts`)

Chinese area scoring removes dead stones, then flood-fills the empty regions. A region bordered
only by black counts for black, only by white for white, and both for neither. Seki falls out
naturally: shared liberties are neutral and seki eyes count. Handicap compensation isn't
implemented yet.

## UI (`src/main.ts`)

- Photos are downscaled to 1600 px before processing.
- The model is fetched with progress and stored in the Cache API when it's available
  (`katago-models-v1`).
- Three stages (`stage` in main.ts): 1 fix stones (photo + board, uncertain rings), 2 confirm
  dead (KataGo marks, tap groups, Refresh), 3 score (territory squares + score card).
- A new photo opens at stage 2, because the stone read is usually right. It opens at stage 1 if
  the board wasn't detected, so the grid can be dragged into place. `unlocked` is the furthest
  stage reachable from the stepper. Confirming a stage raises it, and any change to the stones
  (tap, corner drag, size change) caps it at 2, so the dead stones get re-confirmed.
- KataGo never blocks anything. Confirm and group taps always work. While it runs, the Refresh
  icon spins, and its label shows the download percentage while the model downloads.
  `deadTouched` (set by a group tap or Confirm groups) stops a late answer overwriting the
  user's marks. The answer is still kept in `suggestion`, and Refresh applies it (or requests a
  new run), clearing `deadTouched`. On failure, stage 2's instruction says so.
- Analyses are coalesced (`analyse` / `runAnalyses`). Inference can't be cancelled, so at most
  one run is in flight, and any requests during it collapse into one follow-up on the latest
  stones. Before this, each stone edit queued a ~3 s run, which made step 2 very slow after a
  few edits. Results are dropped if the stones or `boardGeneration` (bumped by Exit and new
  photos) changed meanwhile.
- The model starts loading (and the session is created) when the page opens, so the first
  photo doesn't wait for it.
- Text under the board is limited to plain instructions, by request. Diagnostics such as
  KataGo's timing and expected lead go to the console.
- The start screen shows only the big Camera and Gallery buttons. The header Exit button shows
  while a board is loaded and returns there.
- Any stone edit (or corner drag) clears the dead marks and re-runs KataGo.
- On the photo canvas, dragging a corner refits the grid with `gridFromCorners` and re-reads on
  pointer-up.

## Go clock (`src/clock.ts`, `src/clock-ui.ts`)

- `GoClock` is DOM-free timing over a caller-supplied `now` (`performance.now()`). Time is
  charged on `tick`, which the UI calls every animation frame, and on each press. Main time is
  used first, and any overflow in the same tick goes into byo-yomi. Byo-yomi refills when the
  player ends their turn after main time is gone. The Periods setting is the total number of
  byo-yomi periods (0 behaves as 1). Running out of one starts the next (in a loop, in case
  the page was asleep for several). Running out of the last flags the player and stops the
  clock. With byo-yomi 0 that's sudden death. Counts appear only when Periods was set: "(Z)"
  during main time, then "(n left)", counting the periods after the current one, so entering
  byo-yomi with 3 shows "2 left".
- Before the first tap, either half starts the *other* player's clock, as on a chess clock. After
  that only the running player's half responds. Taps are on `pointerdown` so a turn ends the
  instant the screen is touched.
- The clock is a fixed full-screen overlay (`#clock`), drawn over the top bar. Player 0 is the
  bottom half and player 1 the top half, which is rotated 180°. Settings live in
  `localStorage["clock-settings"]` as `{mainSec, byoSec, periods}`. The config screen is a main.ts view
  (`clockConfigOpen` in `refresh`), and leaving the clock returns to it.
- A Screen Wake Lock is held while the clock is open, and taken again on `visibilitychange`
  because the browser drops it whenever the page is hidden. It's best-effort, since it needs a
  secure context, so plain-http LAN testing won't get one.
- End game: shown in place of Exit and Reset only while the clock runs (`clock.running`), so
  neither can be hit by accident mid-game. It pauses, then asks; Yes calls `GoClock.end`
  (`ended`, part of `finished`). `GoClock` adds every charged ms to the player's `used` total
  (minus any overrun past zero when flagged), shown under each half once `finished`.
- Byo-yomi announcements: `GoClock.periodStarts` counts period starts (main time running out
  when there is byo-yomi, then each rollover). A move refilling the period doesn't count, and
  neither does the first period of a game with no main time. `render` speaks once per
  increase. The WebView has no `speechSynthesis`, so the app uses `SpeechPlugin.java`
  (Android `TextToSpeech`; the manifest's `<queries>` needs `TTS_SERVICE` or the engine can't be
  bound on Android 11+). It tries Japanese "秒読み" first, then English "byo yomi".
- `#confirm-dialog` is a generic confirmation modal (`askConfirm` in clock-ui.ts) used by
  Reset and Leave. All `dialog.modal`s close as "cancel" on a backdrop tap (main.ts). A click on
  the backdrop has the dialog itself as its target, so it's told apart from the dialog's own
  padding by the dialog's bounding rect.
- Fullscreen: in the Android app, `ImmersivePlugin.java` hides the system bars with
  `WindowInsetsControllerCompat` (swipe shows them briefly). The page uses
  `viewport-fit=cover`, so Capacitor's SystemBars passes the insets to CSS
  (`env(safe-area-inset-*)`) and doesn't pad the WebView. Without it, the padding for the
  camera cutout stayed in fullscreen as a blank strip where the status bar had been. The top
  bar pads itself by the top inset. Status bar icons are set light (over the dark top bar) and
  navigation bar icons dark, in main.ts. The WebView's Fullscreen API only
  hides them for video. In a browser it uses the Fullscreen API. Leaving the clock leaves
  fullscreen.
- Buttons and the clock overlay have `user-select: none` and no touch callout, because a tap
  or hold on Android was selecting their text.

## History (`src/history.ts`)

- IndexedDB database `go-photo-scorer` (the app's old name, kept so saved games survive). Store `games` holds the small records (size, grid `H`,
  stones, dead, uncertain, komi, names, timestamps). Store `photos` holds the 1600 px working
  photo as a JPEG, keyed by game id, so listing the history doesn't load the photos.
- A game is saved the first time it reaches stage 3 (`goTo(3)` → `persistGame`). After that, the
  same entry (`gameId`) is updated whenever stage 3 is entered again, the names are saved, or the
  komi changes on stage 3. Edits made on stages 1–2 only reach the history once re-scored, so a
  saved entry is always a scored board. The photo never changes, so it's written once
  (`photoSaved`).
- We store `H` rather than re-detecting, so reopening shows the exact grid (it may include
  corner drags). Stones aren't re-classified on open; the saved ones are used, and the
  re-encoded JPEG only matters if the user drags corners again.
- Opening a game sets stage 3, `unlocked` 3 and `deadTouched` true, and runs KataGo in the
  background so Refresh on stage 2 has a suggestion without overwriting the saved marks. It also
  shows the game's komi in the box without writing it to localStorage; Exit and new photos put
  the user's own komi back (`restoreKomi`).
- Thumbnails are the board SVG (`renderDiagram`) with area marks, drawn from the record. There's
  no stored image. `.thumb .d-line` thickens the grid lines so they survive the shrink.
- `navigator.storage.persist()` is requested on the first save so the browser is less likely to
  evict the history.
- The photo JPEG is encoded when the photo loads (`photoJpeg`), not on the first save. Chrome runs
  `toBlob` in idle time, which KataGo inference can starve. On the phone, a save started on
  reaching Score could still be running after Exit, so History came up without the new game.
  Saves are chained on `saves`, so they land in order, and `showHistory` awaits it before
  listing.
- Press and hold (550 ms, cancelled by a 10 px move, which means a scroll) or `contextmenu`
  (Android long press, desktop right-click) on an entry opens the `<dialog>` delete
  confirmation. The click that ends a long press is swallowed so it doesn't open the game.
  `-webkit-touch-callout: none` and `user-select: none` stop the WebView's own long-press UI.

## Hosting (GitHub Pages)

- `.github/workflows/pages.yml` builds on every push to `main` and deploys `dist/`. The model is
  over git's 100 MB file limit, so it's an asset on the `katago-model-v1` release, and the
  workflow downloads it into `dist/models/` after the build.
- Pages can't set response headers. `coi-serviceworker` (npm, pinned) re-serves every response
  with COOP/COEP, which makes the page cross-origin isolated. A small plugin in `vite.config.ts`
  copies it to the site root and adds its script tag. It can't go through the bundler, because it
  registers its own script URL and its folder sets its scope. The first visit reloads the page
  once, when the worker takes over.
- Only one service worker can control a scope, so an offline/PWA worker would have to be merged
  with this one.
- The site lives under `/baduk-mobile-companion/` (Vite `base`). Capacitor serves the APK's files
  from `/`, so `npm run apk` uses `vite build --mode android`, which sets base `/` and leaves out
  the service worker. The model URL is relative, so it works under both.

## Android app ID

It was `com.aidanbrocklebank.gophotoscorer` until December 2026, and is now
`io.github.aidanbrocklebank.badukmobilecompanion`. Android treats that as a different app with its
own empty storage. Both serve the page from `https://localhost`, so the WebView's IndexedDB and
Local Storage folders can be copied from one to the other.

## Prior art

- kaya-go on Hugging Face: ONNX KataGo models (b28 only, very large) and "moku" RT-DETR Go board
  detectors (AGPL, not used).
- KifuCam (open-source Android) and various commercial scan features.

## Camera photos in the Android app (`CameraCapturesPlugin.java`)

- With `<input capture>`, Capacitor's `BridgeWebChromeClient` has the camera app write the photo
  to a temp file (`JPEG_<date>_<time>_<n>.jpg`) in `getExternalFilesDir(DIRECTORY_PICTURES)`
  and never deletes it. Left alone, every shot piled up there at full size, out of the gallery.
- A local Capacitor plugin (`CameraCaptures`, registered in `MainActivity`) has
  `moveToGallery()`. It copies every `.jpg` in that folder into MediaStore under
  `Pictures/Go Mobile Companion` (named `IMG_<date>_<time>.jpg`, with `DATE_TAKEN` from the file
  time), then deletes the temp file. Empty files (cancelled captures) are just deleted, and a
  failed copy keeps its file for the next call.
- JS calls it after `loadPhoto` settles, for both inputs (Android's chooser can offer the camera
  for the gallery input too). It has to wait until then because the WebView reads the picked
  file through its content URI, so deleting it any earlier would break the read.
- Scoped MediaStore inserts need no permission on API 29+. Below that the call does nothing and
  the files stay put (minSdk is 24, but the target phone is far newer).
- The browser version can't do this. Chrome handles the camera itself and doesn't keep a copy.
