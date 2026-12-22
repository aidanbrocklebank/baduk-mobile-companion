# TODO

- [ ] Test on the phone with real end-of-game photos; add any misreads to `samples/` with ground truth
- [ ] Try 13×13 and 19×19 boards (untested; nothing in the samples)
  - [x] 13×13: five real games in `samples/`, all read correctly, KataGo agrees with the count
  - [ ] 19×19: still no real photos
- [ ] Three real 9×9 photos on the phone (10 Nov ×2, 2 Dec 12:58) get a misplaced grid; add them as samples with ground truth and fix
- [ ] Smaller model download: fix the fp16 conversion, or use a smaller network
- [ ] Serve over https (e.g. Tailscale serve or a static host) so the phone keeps the model cached and can run wasm multi-threaded
  - [ ] GitHub Pages is set up; check on the phone that the model stays cached and the page is cross-origin isolated
- [ ] Handicap compensation option for Chinese scoring
- [ ] Make it installable as a PWA (manifest + service worker, sharing the one coi-serviceworker uses) for offline use
- [ ] Move vision work into a web worker if photo processing feels slow on the phone
- [ ] Export/Import game history
- [x] Pull the 13×13 game photos off the phone as samples, and use them to improve board recognition
