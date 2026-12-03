import { html, nothing, type TemplateResult } from "lit-html";
import styles from "./base-layout.css?inline";

const baseLayoutStyleSheet = new CSSStyleSheet();
baseLayoutStyleSheet.replaceSync(styles);

export { baseLayoutStyleSheet };

export interface BaseLayoutOptions {
  content: TemplateResult;
  submenu?: TemplateResult;
}

/**
 * Wrap page content with the optional secondary navigation row.
 * The persistent main menu lives in the document shell, above the routed page.
 */
export function baseLayout({ content, submenu }: BaseLayoutOptions) {
  return html`
    <div class="base-layout">
      ${submenu
        ? html`<nav class="base-layout-submenu" aria-label="Page navigation">
            ${submenu}
          </nav>`
        : nothing}
      <div class="base-layout-content">${content}</div>
    </div>
  `;
}
