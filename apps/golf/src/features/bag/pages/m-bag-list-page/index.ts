import { MElement } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { globalStyleSheet } from "../../../../styles/global-styles";
import {
  baseLayout,
  baseLayoutStyleSheet,
} from "../../../shared/templates/base-layout";
import {
  applicationPage,
  applicationPageStyleSheet,
} from "../../../shared/templates/application-page";
import { html, render } from "lit-html";
import "../../components/m-club-list";
import "../../components/m-shot-type-list";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

/**
 * Bag list page - shows tabs for clubs and shot-types
 * Route: /bag
 * 
 * @customElement
 * @tagname m-bag-list-page
 */
export class MBagListPage extends MElement {
  static tagName = "m-bag-list-page";

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot!.adoptedStyleSheets = [
      globalStyleSheet,
      baseLayoutStyleSheet,
      applicationPageStyleSheet,
      baseStyleSheet,
    ];
  }

  connectedCallback() {
    this.render();
  }

  private render() {
    render(
      baseLayout({
        content: applicationPage({
          title: "Bag",
          content: html`
            <div class="page-container">
              <div class="content">
                <m-club-list interactive class="club-list"></m-club-list>
                <m-shot-type-list interactive class="shot-type-list"></m-shot-type-list>
              </div>
            </div>
          `,
        }),
      }),
      this.shadowRoot!,
    );
  }
}

export default MBagListPage;
