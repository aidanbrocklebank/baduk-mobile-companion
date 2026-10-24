import { defineConfig } from "vite";

export default defineConfig({
  // onnxruntime-web ships its own wasm loader; pre-bundling breaks its asset URLs.
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  server: { host: true },
  preview: { host: true },
});
