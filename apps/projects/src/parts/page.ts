import { html, nothing, type TemplateResult } from "lit-html";

export function page(options: {
  title: string;
  context?: string | undefined;
  back?: { href: string; label: string };
  detail?: boolean;
  actions?: TemplateResult;
  content: TemplateResult;
}): TemplateResult {
  return html`
    <div class="page">
      ${options.back
        ? html`<a class="page-back" href=${options.back.href}>
          <span class="back-label">← ${options.back.label}</span>
          ${options.detail ? html`<span class="close-label">Close details ×</span>` : nothing}</a>`
        : nothing}
      <header class="page-header">
        <div>${options.context ? html`<p class="page-context">${options.context}</p>` : nothing}
          <h1 tabindex="-1">${options.title}</h1></div>
        ${options.actions ?? nothing}
      </header>
      ${options.content}
    </div>`;
}

export function itemPath(type: "tasks" | "fragments", key: string, from: string): string {
  return `/${type}/${encodeURIComponent(key)}?from=${encodeURIComponent(from)}`;
}

export function pathKey(segment: string): string {
  try { return decodeURIComponent(segment); } catch { return segment; }
}
