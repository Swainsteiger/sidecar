import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// The Car Thing runs Chrome 69: it loads ES modules but lacks newer syntax (optional chaining etc.),
// so everything is lowered to Chrome 64-era JavaScript. Served by the companion from dist/ui.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  build: {
    outDir: fileURLToPath(new URL("../dist/ui", import.meta.url)),
    emptyOutDir: true,
    target: ["chrome64"],
    cssTarget: ["chrome61"],
    assetsInlineLimit: 0,
  },
});
