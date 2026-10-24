import { defineConfig } from "vite";

function isolation() {
  return { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
}

export default defineConfig({
  // onnxruntime-web ships its own wasm loader; pre-bundling breaks its asset URLs.
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  // We only use the CPU (wasm) backend, so ship onnxruntime's wasm-only build: a ~11 MB wasm
  // instead of the ~28 MB WebGPU/JSEP one. Node tools keep the default entry, which can load
  // its wasm from disk.
  resolve: { alias: [{ find: /^onnxruntime-web$/, replacement: "onnxruntime-web/wasm" }] },
  build: {
    rollupOptions: {
      output: {
        // onnxruntime starts its proxy worker from its own script URL (import.meta.url). If it's
        // bundled into the main chunk, the worker loads the whole app and dies on `document`.
        manualChunks: (id) => (id.includes("onnxruntime-web") ? "ort" : undefined),
      },
    },
  },
  // Cross-origin isolation lets onnxruntime use multi-threaded wasm (only effective in a secure
  // context: localhost or https, not plain-http LAN).
  server: { host: true, headers: isolation() },
  preview: { host: true, headers: isolation() },
});
