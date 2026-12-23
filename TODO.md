# TODO

- [ ] Add sample 19x19 games and improve correctness of board recognition
- [ ] Smaller model download: fix the fp16 conversion, or use a smaller network
- [ ] Verify that the model stays cached and can run wasm multi-threaded
- [ ] Make it installable as a PWA (manifest + service worker, sharing the one coi-serviceworker uses) for offline use
- [ ] Move vision work into a web worker if photo processing feels slow on the phone
- [ ] Export/Import game history