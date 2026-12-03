import { html, type TemplateResult } from "lit-html";
import styles from "./application-page.css?inline";

const applicationPageStyleSheet = new CSSStyleSheet();
applicationPageStyleSheet.replaceSync(styles);

export { applicationPageStyleSheet };

export interface ApplicationPageOptions {
  title: string;
  content: TemplateResult;
}

/** Add the standard page heading section inside the app's base layout. */
export function applicationPage({ title, content }: ApplicationPageOptions) {
  return html`
    <div class="application-page">
      <header class="application-page-header">
        <h1>${title}</h1>
      </header>
      <div class="application-page-content">${content}</div>
    </div>
  `;
}
