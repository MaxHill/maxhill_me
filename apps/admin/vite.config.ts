import { defineConfig, type Plugin } from "vite";
import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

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

export default defineConfig({
  server: { port: 8082 },
  build: { target: "esnext", sourcemap: true },
  plugins: [fontsPlugin()],
});
