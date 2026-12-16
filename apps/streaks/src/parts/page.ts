import { html, nothing, type TemplateResult } from "lit-html";
import { "ref" as reference } from "lit-html/directives/ref.js";
import { startDither, type DitherShape } from "@maxhill/web-component-utils/dither";

// The latest bar heights for each hero canvas; renders replace them.
const heights = new WeakMap<Element, number[]>();
const started = new WeakSet<Element>();

// Bars take the right half, or a bit less on tall (phone) heroes, where the
// title takes more of the width.
const left = (aspect: number) => (aspect > 0.6 ? 0.6 : 0.5);
const RIGHT = 0.97;
const BASE = 0.9;

/**
 * Dithered bars in the right half of the hero, one per value: 0 to 1 fills a
 * bar that tall, 0 leaves a dotted baseline, and a negative value (a day that
 * has not come yet) a fainter one. Each bar is densest at its foot.
 */
function barsShape(canvas: Element): DitherShape {
  return (u, v, t, { aspect, cell }) => {
    const values = heights.get(canvas) ?? [];
    const start = left(aspect);
    const slot = (RIGHT - start) / values.length;
    const index = Math.floor((u - start) / slot);
    const value = values[index];
    if (value === undefined || u < start || (u - start) / slot - index > 0.75 || v > BASE) {
      return 0;
    }
    if (value <= 0) {
      return v > BASE - (cell * 2) / aspect ? (value === 0 ? 0.45 : 0.15) : 0;
    }
    const top = BASE - 0.7 * value - 0.01 * Math.sin(t * 3 + index);
    return v < top ? 0 : 0.3 + (0.7 * (v - top)) / (BASE - top);
  };
}

function attach(bars: number[]) {
  return (canvas?: Element) => {
    if (!(canvas instanceof HTMLCanvasElement)) {
      return;
    }
    heights.set(canvas, bars);
    if (!started.has(canvas)) {
      started.add(canvas);
      startDither(canvas, barsShape(canvas));
    }
  };
}

/**
 * The routed page: a full-width hero with an optional back link, a label,
 * the heading with actions, and dithered bars from `bars`, then the content.
 */
export function page(options: {
  title: string;
  label?: string;
  bars?: number[];
  back?: { href: string; label: string };
  actions?: TemplateResult;
  content: TemplateResult;
}): TemplateResult {
  const { title, label, bars = [], back, actions, content } = options;
  return html`
    <header class="hero">
      <canvas class="dither" aria-hidden="true" ${reference(attach(bars))}></canvas>
      ${back ? html`<a class="page-back" href=${back.href}>← ${back.label}</a>` : nothing}
      ${label ? html`<p class="hero-label">${label}</p>` : nothing}
      <div class="page-header">
        <h1>${title}</h1>
        ${actions ?? nothing}
      </div>
    </header>
    <div class="page">${content}</div>
  `;
}
