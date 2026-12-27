import { html, type TemplateResult } from "lit-html";

/** A handle that reorders its list item by dragging, or by arrow keys when focused. */
export function dragHandle(options: {
  label: string;
  onMove: (offset: number) => void;
}): TemplateResult {
  const { label, onMove } = options;
  return html`
    <button
      type="button"
      class="drag-handle"
      aria-label=${`Move ${label}`}
      title="Drag, or use the arrow keys, to reorder"
      @reorder=${(event: CustomEvent<{ offset: number }>) => onMove(event.detail.offset)}
    >
      <svg width="12" height="18" viewBox="0 0 12 18" aria-hidden="true" fill="currentColor">
        <rect x="1" y="2" width="3" height="3" /><rect x="8" y="2" width="3" height="3" />
        <rect x="1" y="7.5" width="3" height="3" /><rect x="8" y="7.5" width="3" height="3" />
        <rect x="1" y="13" width="3" height="3" /><rect x="8" y="13" width="3" height="3" />
      </svg>
    </button>
  `;
}
