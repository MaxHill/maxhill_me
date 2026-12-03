import { MElement } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { globalStyleSheet } from "../../../../styles/global-styles";
import {
  baseLayout,
  baseLayoutStyleSheet,
} from "../../../shared/templates/base-layout";
import { html, render } from "lit-html";
import "../../components/m-club-list";
import "../../components/m-club-form";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

/**
 * Bag add page - shows list + add form
 * Route: /bag/add
 * 
 * @customElement
 * @tagname m-bag-add-page
 */
export class MBagAddPage extends MElement {
  static tagName = "m-bag-add-page";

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
  }

  private render() {
    render(
      baseLayout({
        submenu: html`
          <a href="/bag">← Back to Bag</a>
          <span class="base-layout-title">Bag</span>
        `,
        content: html`
        <div class="page-container">
          <m-club-list interactive class="club-list"></m-club-list>
          <m-club-form class="form"></m-club-form>
        </div>
      `,
      }),
      this.shadowRoot!,
    );
  }
}

export default MBagAddPage;
