import styleCss from "@maxhill/css/style.css" with { type: "file" };
import plexRegular from "@maxhill/css/fonts/optimized/IBMPlexMono-Regular.woff2" with {
  type: "file",
};
import plexMedium from "@maxhill/css/fonts/optimized/IBMPlexMono-Medium.woff2" with {
  type: "file",
};
import plexBold from "@maxhill/css/fonts/optimized/IBMPlexMono-Bold.woff2" with { type: "file" };
import departure from "@maxhill/css/fonts/optimized/DepartureMono-Regular.woff2" with {
  type: "file",
};
import ditherModule from "@maxhill/web-component-utils/dither" with { type: "file" };

// A file import gives the file's path, but TypeScript types this one as the
// module it would be when imported as code.
const ditherJs = ditherModule as unknown as string;

// The shared stylesheet, its fonts, and the dither engine, served by auth
// itself. `bun build --compile` embeds these files in the binary.
const files: Record<string, [path: string, type: string]> = {
  "/assets/style.css": [styleCss, "text/css"],
  "/assets/dither.js": [ditherJs, "text/javascript"],
  "/fonts/optimized/IBMPlexMono-Regular.woff2": [plexRegular, "font/woff2"],
  "/fonts/optimized/IBMPlexMono-Medium.woff2": [plexMedium, "font/woff2"],
  "/fonts/optimized/IBMPlexMono-Bold.woff2": [plexBold, "font/woff2"],
  "/fonts/optimized/DepartureMono-Regular.woff2": [departure, "font/woff2"],
};

/** Bun.serve routes for the sign-in pages' static files. */
export function assetRoutes(): Record<string, () => Response> {
  return Object.fromEntries(
    Object.entries(files).map(([route, [path, type]]) => [
      route,
      () =>
        new Response(Bun.file(path), {
          headers: { "Content-Type": type, "Cache-Control": "public, max-age=3600" },
        }),
    ]),
  );
}
