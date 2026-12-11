// A CRT screen effect over the whole page: scanlines, chromatic aberration, a
// color grade, and a vignette. Adapted from Josh W. Comeau's effect on
// https://buttons.joshwcomeau.com. Any `input.crt-slider` range control (0–1)
// sets the strength, which persists in localStorage. At 0 the layers are not
// rendered, so the effect costs nothing until someone turns it on.

const STORAGE_KEY = "crt-strength";
const FILTER_ID = "crt-chromatic-aberration";

// The layers live in a display: contents container on <html>, outside <body>:
// Astro swaps <body> on navigation, and a container box would create a
// stacking context that stops the scanlines from blending with the page.
const OVERLAY_MARKUP = `
  <div data-crt-layer="scanlines" style="
    position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;
    mix-blend-mode: hard-light;
    background: repeating-linear-gradient(to bottom,
      hsl(210deg 15% 6% / 1) 0px var(--crt-line),
      hsl(210deg 15% 50% / 0.75) var(--crt-line) calc(var(--crt-line) + var(--crt-gap)));
  "></div>
  <svg aria-hidden="true" style="position: absolute; width: 0; height: 0;">
    <filter id="${FILTER_ID}" primitiveUnits="userSpaceOnUse"
      color-interpolation-filters="sRGB">
      <feColorMatrix in="SourceGraphic" type="matrix" result="red"
        values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" />
      <feOffset in="red" dx="-1" dy="0" result="redShifted" />
      <feColorMatrix in="SourceGraphic" type="matrix" result="green"
        values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" />
      <feColorMatrix in="SourceGraphic" type="matrix" result="blue"
        values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" />
      <feOffset in="blue" dx="1" dy="0" result="blueShifted" />
      <feBlend in="redShifted" in2="green" mode="screen" result="redGreen" />
      <feBlend in="redGreen" in2="blueShifted" mode="screen" result="aberrated" />
      <feComposite in="aberrated" in2="SourceGraphic" operator="arithmetic"
        k1="0" k2="0" k3="1" k4="0" />
    </filter>
  </svg>
  <div data-crt-layer="aberration" style="
    position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;
    backdrop-filter: url(#${FILTER_ID});
  "></div>
  <div data-crt-layer="grade" style="
    position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;
  "></div>
  <div data-crt-layer="vignette" style="
    position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;
    background: radial-gradient(ellipse at center, transparent 60%, hsl(210deg 25% 1%) 100%);
  "></div>
`;

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function storedStrength(): number {
  try {
    const value = Number(localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(value) ? clamp(value) : 0;
  } catch {
    return 0;
  }
}

/** Snap a CSS length to whole device pixels so scanlines stay crisp. */
function devicePixels(css: number): string {
  const ratio = window.devicePixelRatio || 1;
  return `${Math.max(1, Math.round(css * ratio)) / ratio}px`;
}

class CrtEffect {
  private controller = new AbortController();
  private overlay = document.createElement("div");
  private strength = storedStrength();

  start(): void {
    this.overlay.setAttribute("data-crt-overlay", "");
    this.overlay.setAttribute("aria-hidden", "true");
    this.overlay.style.display = "contents";
    this.overlay.innerHTML = OVERLAY_MARKUP;
    // iOS Safari stops repainting content under full-screen backdrop-filter
    // layers: a new page stays blank until the next touch. Keep only the
    // scanlines and vignette there. -webkit-touch-callout exists only on iOS.
    if (CSS.supports("-webkit-touch-callout", "none")) {
      this.layer("aberration").style.display = "none";
      this.layer("grade").style.display = "none";
    }
    const options = { signal: this.controller.signal };
    document.addEventListener("input", (event) => this.input(event), options);
    document.addEventListener("astro:page-load", () => this.render(), options);
    window.addEventListener("resize", () => this.render(), options);
    window.addEventListener(
      "storage",
      (event) => {
        if (event.key === STORAGE_KEY || event.key === null) {
          this.strength = storedStrength();
          this.render();
        }
      },
      options,
    );
    this.render();
  }

  dispose(): void {
    this.controller.abort();
    this.overlay.remove();
  }

  private input(event: Event): void {
    const slider = event.target;
    if (!(slider instanceof HTMLInputElement) || !slider.matches(".crt-slider")) {
      return;
    }
    this.strength = clamp(slider.valueAsNumber);
    try {
      localStorage.setItem(STORAGE_KEY, String(this.strength));
    } catch {
      // Keep the in-memory strength when storage is unavailable.
    }
    this.render();
  }

  private layer(name: string): HTMLElement {
    return this.overlay.querySelector<HTMLElement>(`[data-crt-layer="${name}"]`)!;
  }

  private render(): void {
    document
      .querySelectorAll<HTMLInputElement>("input.crt-slider")
      .forEach((slider) => {
        slider.value = String(this.strength);
      });

    const s = this.strength;
    if (s <= 0) {
      this.overlay.remove();
      return;
    }
    if (!this.overlay.isConnected) {
      document.documentElement.append(this.overlay);
    }

    const scanlines = this.layer("scanlines");
    scanlines.style.opacity = String(s * 0.3);
    scanlines.style.setProperty("--crt-line", devicePixels(1));
    scanlines.style.setProperty("--crt-gap", devicePixels(1));

    // A cubic curve keeps the color fringing subtle until high strengths.
    const fringe = s ** 3;
    const composite = this.overlay.querySelector("feComposite")!;
    composite.setAttribute("k2", String(fringe));
    composite.setAttribute("k3", String(1 - fringe));

    this.layer("grade").style.backdropFilter =
      `saturate(${1 + 0.2 * s}) contrast(${1 + 0.1 * s}) brightness(${1 + 0.2 * s})`;
    // Half strength at most: a full-black edge reads as a dark frame, not a CRT.
    this.layer("vignette").style.opacity = String(0.5 * s);
  }
}

/** Show the CRT effect and bind every `input.crt-slider`, including ones Astro navigation adds. */
export function installCrt(): () => void {
  const effect = new CrtEffect();
  effect.start();
  return () => effect.dispose();
}
