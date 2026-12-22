# Go Mobile Companion (repo: baduk-mobile-companion)

A web app that takes a photo of a physical Go board, reads it into a logical board, has KataGo
suggest dead stones, and scores it with Chinese (area) rules. It's for use on a phone (Pixel 8a)
at the end of a real game. It also has a two-player Go clock (main time + byo-yomi) for
over-the-board play.

Most of the coding here is done by Claude. Keep this file short and current: it's the entry point
for future sessions. Put the in-depth material in `TECH.md`.

## Docs in this repo

- `README.md` is the human how-to guide for installing, configuring and running the program.
  Keep technical internals out of it, and update it when the way you use the program changes.
- `TECH.md` is Claude's own detailed record of the architecture, design decisions and their
  reasons, background research, and gotchas. Expand it freely as you work, and update it
  whenever behaviour or structure changes.
- `TODO.md` is my checkbox list of things to fix or improve. Tick an item (`- [x]`) when it's
  done and verified. You can add indented sub-items to break work down. An indented note I've
  added under a ticked item is a follow-up problem with that fix, so treat it as open.
  Do the clear, direct items; raise open design questions with me instead of building an answer.

## Tech stack

- TypeScript + Vite, no framework. Icons from `lucide` (npm, bundled locally).
- `onnxruntime-web` (wasm) runs a KataGo b18c384nbt network exported to ONNX.
- Python (in `model-build/`, its own venv) is used only to export the model, never at runtime.
- Capacitor 8 wraps `dist/` as an Android app (`android/`, app id
  `io.github.aidanbrocklebank.badukmobilecompanion`). Gradle needs
  JDK 21: set `JAVA_HOME` to a JDK 21.
- GitHub Pages hosts the site at https://aidanbrocklebank.github.io/baduk-mobile-companion/.
  `.github/workflows/pages.yml` deploys every push to `main`, taking the model from a release asset.
- `public/models/katago.onnx` (115 MB) is generated and gitignored, as are `model-build/.venv`,
  `model-build/dl` and `model-build/katago-src`. See README for how to regenerate it.

## Layout

- `src/vision.ts`: photo -> grid homography -> stone classification. `src/geometry.ts` has the
  homography maths.
- `src/katago.ts`: KataGo input encoding, ownership inference and dead-stone suggestions.
- `src/board.ts`: board model, groups and area scoring.
- `src/main.ts`, `src/diagram.ts`, `src/style.css`, `index.html`: UI.
- `src/clock.ts` (DOM-free timing) and `src/clock-ui.ts` (full-screen overlay): Go clock.
- `tools/`: Node harnesses (`run-samples.ts`, `check-katago.ts`).
- `samples/`: test photos plus `<name>.txt` ground-truth boards (rows from the far edge, `.BW`).
- `model-build/`: `export_onnx.py` (checkpoint -> ONNX) and `check_onnx.py` (checks it against
  KataGo's Python encoder).

## Commands

```bash
npm install
npm run dev                       # Vite on :5173/baduk-mobile-companion/, LAN-visible; don't start if already running
npm run check                     # tsc type-check; run before handing changes over
npm run build                     # tsc + static build to dist/
npm run apk                       # build + cap sync + debug APK (set JAVA_HOME to JDK 21 first)
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n io.github.aidanbrocklebank.badukmobilecompanion/.MainActivity
npm run samples -- <outDir>       # read every sample photo, diff against ground truth, write overlays
npx tsx tools/check-katago.ts     # KataGo dead stones + score on each sample's ground truth
```

## Verifying changes

- Vision changes: `npm run samples` must stay at `0 wrong`. Look at the overlay JPEGs it writes
  (the grid is red, black reads are green dots, white reads magenta, uncertain points orange; in the app they're red dashed rings).
  When adding a sample, write its `.txt` only after checking the read against the photo by eye.
- KataGo changes: `tools/check-katago.ts`, and compare with `model-build/check_onnx.py` for
  encoding changes.
- UI: drive it in a browser MCP at phone width (~412 px). File inputs are easiest to fill by
  fetching `/baduk-mobile-companion/samples/<name>.jpg` in-page and dispatching `change` with a DataTransfer.
- There is no unit test suite beyond these harnesses.

## Invariants & gotchas

- Board indices are row-major `y * size + x`, with y = 0 at the far edge of the photo.
- The KataGo encoding must match `katago-src/python/katago/game/features.py`. Ownership comes
  out from the perspective of the player to move, so flip it for White.
- `vite.config.ts` excludes `onnxruntime-web` from pre-bundling, which would otherwise break its
  wasm URLs.
- The Cache API, multi-threaded wasm and SharedArrayBuffer only work in a secure context, so
  plain-http LAN testing on the phone is single-threaded and doesn't keep the model in the
  Cache API.
- This repo is public. Keep personal details out of it: local paths, and names, places or
  location metadata in sample photos.
- The site's base path is `/baduk-mobile-companion/`, but the APK needs `/`, so `npm run apk`
  builds with `--mode android`. A plain `npm run build` before `cap sync` gives a blank app.
- The IndexedDB name is still `go-photo-scorer`, the app's old name. Renaming it loses saved games.
- KataGo must never block the UI flow. Its answers only fill in dead marks the user hasn't
  touched (see TECH.md, UI).
- Browser bundles alias `onnxruntime-web` to `onnxruntime-web/wasm` (vite.config.ts). Node tools
  must keep the default entry, because the wasm-only build can't load its wasm from disk.
- In the Android app (`isNativeApp()`), the model is read straight from the APK assets and not
  copied into the Cache API.
- Changing `vite.config.ts` restarts the dev server, which reloads open pages.
- Vision code must stay DOM-free (it takes a plain RGBA image) so the Node harness can run it.
