// SPDX-License-Identifier: MIT
import { defineConfig, type Plugin } from "vite";

/** Asks for the three everyday font files with the page, not once text needs
 * them: nothing is drawn in another typeface first. */
const preloadFonts: Plugin = {
  name: "studio-preload-fonts",
  transformIndexHtml: (_html, { bundle }) =>
    Object.keys(bundle ?? {})
      .filter((file) => /-latin-wght-normal-[^/]*\.woff2$/.test(file))
      // As the build came to them otherwise: another page for the same source.
      .sort()
      .map((file) => ({
        tag: "link",
        attrs: {
          rel: "preload",
          as: "font",
          type: "font/woff2",
          crossorigin: "",
          href: "/" + file,
        },
        injectTo: "head" as const,
      })),
};

export default defineConfig({
  root: "web",
  plugins: [preloadFonts],
  worker: { format: "es" },
  resolve: { dedupe: ["react", "react-dom"] },
  build: {
    outDir: "../dist-web",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // What reads a language comes with the first file of it.
          if (/@lezer\/(javascript|go|rust)\//.test(id)) return;
          if (id.includes("@codemirror") || id.includes("@lezer"))
            return "editor";
          if (id.includes("node_modules/react")) return "react";
        },
      },
    },
  },
  server: { host: "127.0.0.1" },
});
