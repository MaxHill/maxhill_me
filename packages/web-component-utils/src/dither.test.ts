import { expect, fixture, html } from "@open-wc/testing";
import { startDither } from "./dither";

// 48×24 CSS pixels is 8×4 cells of 6px: two 4×4 dither tiles.
const CELLS = 32;

async function filledCells(darkness: number) {
  const canvas = await fixture<HTMLCanvasElement>(
    html`<canvas style="display: block; width: 48px; height: 24px; color: rgb(255 0 0)"></canvas>`,
  );
  const stop = startDither(canvas, () => darkness);
  const ctx = canvas.getContext("2d")!;
  const scale = canvas.width / 48;
  const colors: string[] = [];
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 8; x++) {
      const [r, g, b, a] = ctx.getImageData((x * 6 + 2) * scale, (y * 6 + 2) * scale, 1, 1).data;
      if (a > 0) {
        colors.push(`${r},${g},${b}`);
      }
    }
  }
  stop();
  return colors;
}

describe("startDither", () => {
  it("fills cells in proportion to darkness, spread over every tile", async () => {
    expect(await filledCells(0)).to.have.length(0);
    expect(await filledCells(0.5)).to.have.length(CELLS / 2);
    expect(await filledCells(0.3)).to.have.length(10);
    expect(await filledCells(1)).to.have.length(CELLS);
  });

  it("draws in the canvas's CSS color", async () => {
    const colors = await filledCells(1);
    expect(new Set(colors)).to.deep.equal(new Set(["255,0,0"]));
  });
});
