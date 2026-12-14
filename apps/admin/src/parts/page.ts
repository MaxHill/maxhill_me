import { html, nothing, type TemplateResult } from "lit-html";

/** The routed page: an optional back link, the heading with actions, and content. */
export function page(options: {
  title: string;
  back?: { href: string; label: string };
  actions?: TemplateResult;
  content: TemplateResult;
}): TemplateResult {
  const { title, back, actions, content } = options;
  return html`
    <div class="page">
      ${back ? html`<a class="page-back" href=${back.href}>← ${back.label}</a>` : nothing}
      <header class="page-header">
        <h1>${title}</h1>
        ${actions ?? nothing}
      </header>
      ${content}
    </div>
  `;
}
