// An animated halftone on a canvas: a 4×4 ordered dither of a "darkness"
// field, drawn as square cells in the canvas's CSS `color`, so it follows
// the theme. The page supplies the field; the pointer adds a dense spot.

/**
 * The canvas proportions a shape may need: `aspect` is its height over its
 * width, for shapes that must stay round, and `cell` is the width of one cell
 * in `u`, for details that must stay at least a cell wide.
 */
export type DitherGrid = { aspect: number; cell: number };

/**
 * Darkness from 0 (empty) to 1 (solid) at one point of the field.
 * `u` and `v` run from 0 to 1 across and down the canvas, and `t` is time in
 * slow units (0 when the visitor prefers reduced motion).
 */
export type DitherShape = (u: number, v: number, t: number, grid: DitherGrid) => number;

const CELL = 6;

// Thresholds for one 4×4 tile. A cell fills when its darkness beats its own
// threshold, so a darkness of 0.5 fills half the cells, spread evenly.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(
  (v) => (v + 0.5) / 16,
);

// The canvas grid and the pointer, as fractions of the canvas (x < 0: away).
type Field = { cols: number; rows: number; aspect: number; pointer: { x: number; y: number } };

function pointerBoost(u: number, v: number, { pointer, aspect }: Field) {
  if (pointer.x < 0) {
    return 0;
  }
  const d = Math.hypot(u - pointer.x, (v - pointer.y) * aspect);
  return Math.max(0, 0.6 - d * 4);
}

function paint(ctx: CanvasRenderingContext2D, shape: DitherShape, field: Field, t: number) {
  const { cols, rows } = field;
  const grid = { aspect: field.aspect, cell: 1 / cols };
  ctx.clearRect(0, 0, cols * CELL, rows * CELL);
  ctx.fillStyle = getComputedStyle(ctx.canvas).color;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const [u, v] = [x / cols, y / rows];
      if (shape(u, v, t, grid) + pointerBoost(u, v, field) > BAYER[(y % 4) * 4 + (x % 4)]) {
        ctx.fillRect(x * CELL, y * CELL, CELL - 1, CELL - 1);
      }
    }
  }
}

/**
 * Draws `shape` on `canvas` and keeps it animating, sized to the canvas's
 * CSS box. Pointer moves over the canvas's parent add a dense spot.
 * Returns a function that stops the animation and removes the listeners; it
 * also stops by itself once the canvas has left the document.
 */
export function startDither(canvas: HTMLCanvasElement, shape: DitherShape): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return () => {};
  }

  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const area = canvas.parentElement ?? canvas;
  const field: Field = { cols: 0, rows: 0, aspect: 1, pointer: { x: -1, y: -1 } };
  let frame = 0;
  const draw = (now: number) => paint(ctx, shape, field, still ? 0 : now / 4000);

  const resize = () => {
    const { width, height } = canvas.getBoundingClientRect();
    const dpr = devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    field.cols = Math.ceil(width / CELL);
    field.rows = Math.ceil(height / CELL);
    field.aspect = width ? height / width : 1;
    draw(performance.now());
  };

  const track = (event: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    field.pointer =
      event.type === "pointerleave"
        ? { x: -1, y: -1 }
        : { x: (event.clientX - r.left) / r.width, y: (event.clientY - r.top) / r.height };
    if (still) {
      draw(0);
    }
  };

  const loop = (now: number) => {
    if (!canvas.isConnected) {
      stop();
      return;
    }
    draw(now);
    frame = requestAnimationFrame(loop);
  };

  const observer = new ResizeObserver(resize);
  function stop() {
    cancelAnimationFrame(frame);
    observer.disconnect();
    area.removeEventListener("pointermove", track);
    area.removeEventListener("pointerleave", track);
  }
  observer.observe(canvas);
  resize();
  area.addEventListener("pointermove", track);
  area.addEventListener("pointerleave", track);
  if (!still) {
    frame = requestAnimationFrame(loop);
  }

  return stop;
}
