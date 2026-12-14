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

          <m-fit-text font-display class="title">Train with intent</m-fit-text>

          <nav class="actions" aria-label="Golf">
            <a class="action" href="/rounds">
              <div class="art" data-art="golfer" aria-hidden="true"></div>
              <h2>Tiger Five</h2>
              <p>Score rounds, count mistakes</p>
            </a>
            <a class="action" href="/lag-putting">
              <div class="art" data-art="golfball-big" aria-hidden="true"></div>
              <h2>Lag Putting</h2>
              <p>18 putts from 8 to 22 meters</p>
            </a>
            <a class="action" href="/bag">
              <div class="art" data-art="clubs" aria-hidden="true"></div>
              <h2>Bag</h2>
              <p>Your clubs and shot types</p>
            </a>
          </nav>
        </div>
      `,
      }),
      this.shadowRoot!,
    );
  }
}

MLandingPage.define();

export default MLandingPage;
