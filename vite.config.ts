import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

function isolation() {
  return { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
}

/**
 * GitHub Pages can't send the headers above, so the built site adds them with a service worker.
 * It has to be a plain script at the site root: it registers its own URL, and the folder it's
 * in is the scope it controls.
 */
function coiServiceWorker(): Plugin {
  const fileName = "coi-serviceworker.js";
  let base = "/";
  return {
    name: "coi-serviceworker",
    apply: "build",
    configResolved: (config) => void (base = config.base),
    generateBundle() {
      this.emitFile({ type: "asset", fileName, source: readFileSync(`node_modules/coi-serviceworker/${fileName}`) });
    },
    transformIndexHtml: () => [{ tag: "script", attrs: { src: base + fileName }, injectTo: "head-prepend" }],
  };
}

export default defineConfig(({ mode }) => ({
  // GitHub Pages serves the site from /<repo>/. Capacitor serves the APK's copy from /, and its
  // WebView has no use for the service worker (`npm run apk` builds with --mode android).
  base: mode === "android" ? "/" : "/baduk-mobile-companion/",
  plugins: mode === "android" ? [] : [coiServiceWorker()],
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
        manualChunks: (id: string) => (id.includes("onnxruntime-web") ? "ort" : undefined),
      },
    },
  },
  // Cross-origin isolation lets onnxruntime use multi-threaded wasm (only effective in a secure
  // context: localhost or https, not plain-http LAN).
  server: { host: true, headers: isolation() },
  preview: { host: true, headers: isolation() },
}));
