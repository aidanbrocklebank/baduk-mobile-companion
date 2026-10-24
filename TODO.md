# TODO

- [ ] Test on the phone with real end-of-game photos; add any misreads to `samples/` with ground truth
- [ ] Try 13×13 and 19×19 boards (untested; nothing in the samples)
- [ ] Smaller model download: fix the fp16 conversion, or use a smaller network
- [ ] Serve over https (e.g. Tailscale serve or a static host) so the phone keeps the model cached and can run wasm multi-threaded
- [ ] Handicap compensation option for Chinese scoring
- [ ] Make it installable as a PWA (manifest + service worker) for offline use
- [ ] Move vision work into a web worker if photo processing feels slow on the phone
