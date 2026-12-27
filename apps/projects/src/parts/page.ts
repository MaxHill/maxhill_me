import { html, nothing, type TemplateResult } from "lit-html";

export function page(options: {
  title: string;
  context?: string | undefined;
  back?: { href: string; label: string };
  detail?: boolean;
  actions?: TemplateResult;
  content: TemplateResult;
}): TemplateResult {
  return html`<div class="base-layout">
    ${options.back ? html`
      <nav class="base-layout-submenu" aria-label=${options.detail
        ? "Detail navigation" : "Page navigation"}>
        <a href=${options.back.href}>
          <span class="back-label"><span aria-hidden="true">←</span> ${options.back.label}</span>
          ${options.detail ? html`<span class="close-label">Close details
            <span aria-hidden="true">×</span></span>` : nothing}
        </a>
      </nav>` : nothing}
    <div class="page">
      <header class="page-header">
        <div>${options.context ? html`<p class="page-context">${options.context}</p>` : nothing}
          <h1 tabindex="-1">${options.title}</h1></div>
        ${options.actions ?? nothing}
      </header>
      ${options.content}
    </div>
  </div>`;
}

export function itemPath(type: "tasks" | "fragments", key: string, from: string): string {
  return `/${type}/${encodeURIComponent(key)}?from=${encodeURIComponent(from)}`;
}

export function pathKey(segment: string): string {
  try { return decodeURIComponent(segment); } catch { return segment; }
}
