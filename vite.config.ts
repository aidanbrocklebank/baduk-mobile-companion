import { defineConfig } from "vite";

function isolation() {
  return { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
}

export default defineConfig({
  // onnxruntime-web ships its own wasm loader; pre-bundling breaks its asset URLs.
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  // Cross-origin isolation lets onnxruntime use multi-threaded wasm (only effective in a secure
  // context: localhost or https, not plain-http LAN).
  server: { host: true, headers: isolation() },
  preview: { host: true, headers: isolation() },
});
