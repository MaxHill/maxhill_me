// @ts-check
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";

/** @param {string} directory @returns {string[]} */
function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

/**
 * Fill in public/service-worker.js: precache every built file and name the
 * cache after a hash of them, so each deploy replaces the old cache.
 * @returns {import("astro").AstroIntegration}
 */
function serviceWorker() {
  return {
    name: "service-worker-cache",
    hooks: {
      "astro:build:done": ({ dir }) => {
        const dist = fileURLToPath(dir);
        const workerPath = join(dist, "service-worker.js");
        // Button-sound audio is left out: the build emits every sound, but the
        // site plays one, and the service worker caches that one on first load.
        const files = walk(dist)
          .map((path) => `/${relative(dist, path).split("\\").join("/")}`)
          .filter((path) => !/\.(map|mp3)$/.test(path) && path !== "/service-worker.js")
          .sort();
        const hash = createHash("sha256");
        for (const file of files) {
          hash.update(`${file}\n`).update(readFileSync(join(dist, file)));
        }
        const worker = readFileSync(workerPath, "utf8")
          .replace('"cache_name_placeholder"', JSON.stringify(hash.digest("hex").slice(0, 12)))
          .replace('["assets_to_cache_placeholder"]', JSON.stringify(files));
        writeFileSync(workerPath, worker);
      },
    },
  };
}

// https://astro.build/config
export default defineConfig({
  integrations: [mdx(), serviceWorker()],
  build: {
    inlineStylesheets: "never",
  },
  vite: {
    server: {
      watch: {
        ignored: ['!**/node_modules/@maxhill/**']
      }
    }
  }
});
