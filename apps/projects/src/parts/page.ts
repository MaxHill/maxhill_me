import { html, nothing, type TemplateResult } from "lit-html";

export function page(options: {
  title: string;
  back?: { href: string; label: string };
  actions?: TemplateResult;
  content: TemplateResult;
}): TemplateResult {
  return html`
    <div class="page">
      ${options.back
        ? html`<a class="page-back" href=${options.back.href}>← ${options.back.label}</a>`
        : nothing}
      <header class="page-header">
        <div><p class="page-label">$ projects</p><h1 tabindex="-1">${options.title}</h1></div>
        ${options.actions ?? nothing}
      </header>
      ${options.content}
    </div>`;
}
