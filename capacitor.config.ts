import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "io.github.aidanbrocklebank.badukmobilecompanion",
  appName: "Go Mobile Companion",
  webDir: "dist",
  plugins: {
    // The page draws under the system bars (viewport-fit=cover) and pads itself with the
    // safe-area insets, so the clock's fullscreen can also use the status bar's space.
    SystemBars: { initialViewportFitValueHint: "cover" },
  },
};

export default config;
