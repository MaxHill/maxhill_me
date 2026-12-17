import type { DitherShape } from "@maxhill/web-component-utils/dither";

// Dithered drawings for the sign-in pages. The page sends each one to the
// browser as source text (see pages.ts), so each shape must be
// self-contained: no references to anything outside its own body.

/** Ridges flowing out of a warped center, like a fingerprint. */
export const signature: DitherShape = (u, v, t, { aspect, cell }) => {
  const narrow = aspect < 0.8;
  const size = narrow ? aspect * 0.46 : Math.min(0.36, aspect * 0.4);
  // Canvas widths on both axes; a little taller than wide, like a fingertip.
  const x = (u - (narrow ? 0.72 : 0.5)) / 0.8;
  const y = v * aspect - aspect * 0.5;
  const r = Math.hypot(x, y);
  if (r > size) {
    return 0;
  }
  const a = Math.atan2(y, x);
  const warped = r * (1 + 0.18 * Math.sin(2 * a + 0.6)) + 0.02 * Math.sin(5 * a + r * 20);
  // About five cells from ridge to ridge at any canvas size.
  const ridge = Math.cos((warped / (cell * 5)) * 2 * Math.PI - t * 0.8);
  return ridge > 0.35 ? 0.95 * Math.min(1, (size - r) / (size * 0.15)) : 0;
};

/**
 * A large node on a looping path; a small node leaves it, travels the loop
 * with a fading trail, and comes back: the steps that email you a code.
 */
export const roundTrip: DitherShape = (u, v, t, { aspect, cell }) => {
  const narrow = aspect < 0.8;
  const [cx, cy] = [narrow ? 0.66 : 0.56, aspect * 0.5];
  const [rx, ry] = narrow ? [0.26, aspect * 0.3] : [0.33, Math.min(aspect * 0.3, 0.24)];
  const [x, y] = [u - cx, v * aspect - cy];
  // The large node sits on the path's left end.
  const home = Math.max(0, 1 - Math.hypot(x + rx, y) / Math.max(0.07, cell * 4)) * 1.6;

  // One trip takes about 7 seconds (t runs at a quarter of real time), then
  // the traveller rests at home for 2.
  const trip = t === 0 ? 0.4 : Math.min(1, (t * 0.6) % 1.3);
  const angle = Math.PI + 2 * Math.PI * trip;
  const [sx, sy] = [Math.cos(angle) * rx, Math.sin(angle) * ry];
  const traveller = Math.max(0, 1 - Math.hypot(x - sx, y - sy) / Math.max(0.03, cell * 2.5)) * 1.6;

  let path = 0;
  if (Math.abs(Math.hypot(x / rx, y / ry) - 1) < (cell * 0.8) / Math.min(rx, ry)) {
    const full = 2 * Math.PI;
    const behind = (((angle - Math.atan2(y / ry, x / rx)) % full) + full) % full;
    // The trail fades behind the traveller, but never past home.
    const sinceHome = trip * full;
    path = behind < Math.min(2, sinceHome) ? 0.95 - behind * 0.3 : 0.25;
  }
  return Math.max(home, traveller, path);
};
