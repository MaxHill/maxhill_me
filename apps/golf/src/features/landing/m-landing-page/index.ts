import { MElement } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { globalStyleSheet } from "../../../styles/global-styles";
import { html, render } from "lit-html";
import "@maxhill/components/m-fit-text";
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
        <div class="page-container">
          ${renderSyncBanner({
            visible: this.showBanner,
            onSignIn: () => authClient.authorize(),
            onDismiss: () => this.dismiss(),
          })}

          <section class="hero">
            <p class="eyebrow">Golf practice workspace</p>
            <m-fit-text font-display class="title"
              >Train with intent</m-fit-text
            >
            <p class="intro">
              Start a round, tune your bag, and keep your sessions moving
              forward.
            </p>
          </section>

          <section class="actions" aria-label="Next actions">
            <a class="action-card box" href="/rounds">
              <div class="art" data-art="golfer" aria-hidden="true"></div>
              <div class="action-body">
                <p class="action-kicker">On the course</p>
                <h2>Tiger Five rounds</h2>
                <p>
                  Score any number of holes and count the mistakes that cost
                  you strokes.
                </p>
              </div>
              <span class="action-link">Play a round →</span>
            </a>

            <a class="action-card box" href="/lag-putting">
              <div class="art" data-art="golfball-big" aria-hidden="true"></div>
              <div class="action-body">
                <p class="action-kicker">Practice game</p>
                <h2>Lag Putting</h2>
                <p>
                  Start a round, score each putt, and track consistency over 18
                  holes.
                </p>
              </div>
              <span class="action-link">Open game →</span>
            </a>

            <a class="action-card box" href="/bag">
              <div class="art" data-art="clubs" aria-hidden="true"></div>
              <div class="action-body">
                <p class="action-kicker">Equipment</p>
                <h2>Manage bag</h2>
                <p>
                  Update clubs and shot types so your practice data stays
                  useful.
                </p>
              </div>
              <span class="action-link">View bag →</span>
            </a>
          </section>
        </div>
      `,
      }),
      this.shadowRoot!,
    );
  }
}

MLandingPage.define();

export default MLandingPage;
