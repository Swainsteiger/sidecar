import { defineConfig } from "vite";

// `npm run build` (the DeskThing CLI) adds @vitejs/plugin-legacy for Chrome 69 on top of this.
// The modern bundle is also lowered to Chrome 64-era syntax, since the Car Thing's Chrome 69
// runs it rather than the legacy one (it supports ES modules but not optional chaining).
export default defineConfig({
  base: "./",
  build: {
    target: ["chrome64"],
    cssTarget: ["chrome61"],
  },
});
