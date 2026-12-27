import { html, type TemplateResult } from "lit-html";
import { startDrag } from "../../../shared/drag-handle";

/** A handle that reorders its list item by dragging, or by arrow keys when focused. */
export function dragHandle(options: {
  label: string;
  onMove: (offset: number) => void;
}): TemplateResult {
  const { label, onMove } = options;
  const keydown = (event: KeyboardEvent) => {
    const offset = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (offset) {
      event.preventDefault();
      onMove(offset);
    }
  };
  return html`
    <button
      type="button"
      class="drag-handle"
      aria-label=${`Move ${label}`}
      title="Drag, or use the arrow keys, to reorder"
      @pointerdown=${(event: PointerEvent) => startDrag(event, onMove)}
      @keydown=${keydown}
    >
      <svg width="12" height="18" viewBox="0 0 12 18" aria-hidden="true" fill="currentColor">
        <rect x="1" y="2" width="3" height="3" /><rect x="8" y="2" width="3" height="3" />
        <rect x="1" y="7.5" width="3" height="3" /><rect x="8" y="7.5" width="3" height="3" />
        <rect x="1" y="13" width="3" height="3" /><rect x="8" y="13" width="3" height="3" />
      </svg>
    </button>
  `;
}
