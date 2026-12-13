import { defineConfig, type Plugin } from "vite";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";

const require = createRequire(import.meta.url);

/** Serve and ship the fonts that @maxhill/css references as /fonts/... */
function fontsPlugin(): Plugin {
  const fontFile = require.resolve("@maxhill/css/fonts/optimized/IBMPlexMono-Regular.woff2");
  const fontsSource = resolve(fontFile, "..", "..");
  return {
    name: "fonts",
    configureServer(server) {
      server.middlewares.use("/fonts", (request, response, next) => {
        const file = join(fontsSource, (request.url ?? "").split("?")[0] ?? "");
        if (!file.startsWith(fontsSource) || !existsSync(file) || !statSync(file).isFile()) {
          return next();
        }
        response.setHeader("Content-Type", file.endsWith(".woff2") ? "font/woff2" : "font/woff");
        response.end(readFileSync(file));
      });
    },
    closeBundle() {
      cpSync(fontsSource, resolve(__dirname, "dist/fonts"), { recursive: true });
    },
  };
}

function walk(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

/**
 * Fill in the service worker's precache list and name its cache after a
 * hash of the built files, so each deploy replaces the old cache.
 */
function serviceWorkerPlugin(): Plugin {
  return {
    name: "service-worker-cache",
    apply: "build",
    // After fontsPlugin, so the fonts are precached too.
    enforce: "post",
    closeBundle() {
      const dist = resolve(__dirname, "dist");
      const workerPath = join(dist, "service-worker.js");
      // Button-sound audio is left out: the build emits every sound, but the
      // app plays one, and the service worker caches that one on first load.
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
  };
}

export default defineConfig({
  server: { port: 8081 },
  build: {
    target: "esnext",
    sourcemap: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        "service-worker": resolve(__dirname, "src/service-worker.ts"),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "service-worker" ? "service-worker.js" : "assets/[name]-[hash].js",
      },
    },
  },
  plugins: [fontsPlugin(), serviceWorkerPlugin()],
});
