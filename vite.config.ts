// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

// Hosted as a static site (GitHub Pages). `BASE_PATH` lets CI serve the app from a
// subfolder like "/rg2rotas/" (project page); defaults to "/" for local dev, user
// pages ("<user>.github.io") and custom domains.
const base = process.env["BASE_PATH"] ?? "/";

export default defineConfig({
  vite: {
    base,
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
    // No SSR at runtime: the build emits a static shell that boots entirely in the browser,
    // so the output can be served from any static host (GitHub Pages).
    spa: {
      enabled: true,
    },
  },
});
