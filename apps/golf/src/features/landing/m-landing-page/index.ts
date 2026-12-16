import { MElement } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { globalStyleSheet } from "../../../styles/global-styles";
import { html, render, svg, type TemplateResult } from "lit-html";
import { startDither, type DitherShape } from "@maxhill/web-component-utils/dither";
import { authClient } from "../../auth/auth-client";
import { UserSettingsService } from "../../user-settings/user-settings-service";
import { get_DB } from "../../../db";
import { renderSyncBanner } from "../../user-settings/sync-banner";
import {
  baseLayout,
  baseLayoutStyleSheet,
} from "../../shared/templates/base-layout";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

const HOLE = 0.86;
const TEE = 0.42;
const green = (u: number) => 0.8 + 0.03 * Math.sin(u * 4 + 1);

// A putt on loop: the ball rolls over a dithered green, slows down, and drops
// into the hole under the flag. Reduced motion shows it mid-roll.
const putt: DitherShape = (u, v, t, { aspect, cell }) => {
  const surface = green(u);
  const top = surface - 0.42;
  const holeDepth = (cell * 3) / aspect;
  if (Math.abs(u - HOLE) < Math.max(0.012, cell * 2) && v > surface && v < surface + holeDepth) {
    return 0;
  }
  if (Math.abs(u - HOLE) < cell * 0.6 && v > top && v < surface) {
    return 1;
  }
  const flag = (u - HOLE) / Math.max(0.06, cell * 7);
  if (flag > 0 && flag < 1 && v > top && v < top + 0.1 * (1 - flag)) {
    return 0.8;
  }
  const roll = t === 0 ? 0.65 : (t * 0.8) % 1.4;
  if (roll < 1) {
    const ball = TEE + (HOLE - TEE) * (1 - (1 - roll) ** 2);
    const r = Math.max(0.014, cell * 2.5);
    // u and v in the same units: one unit of v is `aspect` units of u.
    if (Math.hypot(u - ball, (v - green(ball)) * aspect + r) < r) {
      return 1;
    }
    if (u > TEE && u < ball && Math.abs((v - surface) * aspect + cell) < cell * 0.6) {
      return 0.5 * ((u - TEE) / (ball - TEE));
    }
  }
  // Darker with depth and a little to the right; adding the two keeps the
  // dither's threshold bands running along the slope instead of across it.
  return v > surface ? 0.08 + (v - surface) * 3.5 + 0.12 * u : 0;
};

// Small drawings in currentColor, so they invert with the panel on hover.
const art: Record<string, TemplateResult> = {
  // A scorecard row: five boxes, two crossed out as mistakes.
  scorecard: html`<svg viewBox="0 0 120 40">
    ${[0, 1, 2, 3, 4].map(
      (i) => svg`<rect x=${4 + i * 23} y="11" width="18" height="18" />
        ${i < 2 ? svg`<path d="M${8 + i * 23} 15 l10 10 m0 -10 l-10 10" />` : ""}`,
    )}
  </svg>`,
  // Rings around the hole, like a lag putting target.
  target: html`<i class="rings"></i>`,
  // A set of clubs, long to short, each with a small head.
  clubs: html`<svg viewBox="0 0 120 60">
    ${[0, 1, 2, 3, 4, 5, 6].map((i) => {
      const [x, top] = [24 + i * 12, 6 + i * 5];
      return svg`<path d="M${x} 56 V${top} l6 2" />`;
    })}
  </svg>`,
};

const entries = [
  {
    href: "/rounds",
    kind: "Game",
    art: "scorecard",
    title: "Tiger Five",
    text: "Score rounds, count mistakes",
  },
  {
    href: "/lag-putting",
    kind: "Drill",
    art: "target",
    title: "Lag Putting",
    text: "18 putts from 8 to 22 meters",
  },
  { href: "/bag", kind: "Setup", art: "clubs", title: "Bag", text: "Your clubs and shot types" },
];

/**
 * Landing page - links to the app's main features.
 * Route: /
 *
 * @customElement
 * @tagname m-landing-page
 *
 * @slot - Default slot for page content
 */
export class MLandingPage extends MElement {
  static tagName = "m-landing-page";

  private showBanner = false;
  private unsubscribe?: () => void;
  private stopDither?: () => void;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot!.adoptedStyleSheets = [
      globalStyleSheet,
      baseLayoutStyleSheet,
      baseStyleSheet,
    ];
  }

  connectedCallback() {
    this.render();
    this.stopDither = startDither(this.shadowRoot!.querySelector("canvas")!, putt);
    void this.initialize();
  }

  // Sign-in and sign-out replace the DB connection, so look it up each time.
  private async settings() {
    return new UserSettingsService(await get_DB());
  }

  private async initialize() {
    const settings = await this.settings();
    if (!this.isConnected) {
      return;
    }

    this.unsubscribe = authClient.onAuthChange((authenticated) => {
      if (authenticated) {
        this.showBanner = false;
      } else {
        this.showBanner = true;
        // Best effort: a quick sign-in can replace the connection again.
        void this.settings()
          .then((current) => current.kv.remove("banner_dismissed"))
          .catch((error) => console.warn("Could not reset the sync banner", error));
      }
      this.render();
    });

    const token = await authClient.getToken();
    if (!this.isConnected) {
      return;
    }

    if (!token) {
      const dismissed = await settings.kv.get("banner_dismissed");
      if (!this.isConnected) {
        return;
      }
      this.showBanner = dismissed !== true;
    }

    this.render();
  }

  disconnectedCallback() {
    this.unsubscribe?.();
    this.stopDither?.();
  }

  private dismiss() {
    this.showBanner = false;
    void this.settings().then((current) => current.kv.set("banner_dismissed", true));
    this.render();
  }

  private render() {
    render(
      baseLayout({
        content: html`
        <div class="banner">
          ${renderSyncBanner({
            visible: this.showBanner,
            onSignIn: () => authClient.authorize(),
            onDismiss: () => this.dismiss(),
          })}
        </div>

        <section class="hero" aria-labelledby="hero-title">
          <canvas class="dither" aria-hidden="true"></canvas>
          <p class="label">$ golf --practice</p>
          <h1 id="hero-title">Tools for your game</h1>
        </section>

        <nav class="index" aria-label="Golf">
          ${entries.map(
            (entry, i) => html`
              <a class="panel" href=${entry.href}>
                <span class="panel-head">
                  <span class="number">${String(i + 1).padStart(2, "0")}</span>
                  <span class="kind">${entry.kind}</span>
                </span>
                <span class="art" data-art=${entry.art} aria-hidden="true">${art[entry.art]}</span>
                <h2 class="title">${entry.title}</h2>
                <p class="text">${entry.text}</p>
              </a>
            `,
          )}
        </nav>
      `,
      }),
      this.shadowRoot!,
    );
  }
}

MLandingPage.define();

export default MLandingPage;
