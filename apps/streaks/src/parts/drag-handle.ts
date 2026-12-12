import { html, type TemplateResult } from "lit-html";

/**
 * Drag the list item that holds the handle to a new place among its
 * siblings. The other items slide aside while dragging; on drop,
 * `onMove` receives how many places the item moved (negative is up).
 */
function startDrag(event: PointerEvent, onMove: (offset: number) => void): void {
  const handle = event.currentTarget as HTMLElement;
  const item = handle.closest("li");
  const list = item?.parentElement;
  if (!item || !list || event.button !== 0) {
    return;
  }
  event.preventDefault();
  const items = [...list.children] as HTMLElement[];
  const index = items.indexOf(item);
  const rects = items.map((element) => element.getBoundingClientRect());
  const height = rects[index]!.height;
  const startY = event.clientY;
  let target = index;

  handle.setPointerCapture(event.pointerId);
  list.classList.add("reordering");
  item.classList.add("dragging");

  const move = (moveEvent: PointerEvent) => {
    const offsetY = moveEvent.clientY - startY;
    const center = rects[index]!.top + height / 2 + offsetY;
    target = rects.filter((rect, other) =>
      other !== index && rect.top + rect.height / 2 < center).length;
    item.style.transform = `translateY(${offsetY}px)`;
    items.forEach((element, other) => {
      if (other === index) {
        return;
      }
      const shift = other > index && other <= target ? -height
        : other < index && other >= target ? height : 0;
      element.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  };
  const end = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", end);
    handle.removeEventListener("pointercancel", end);
    items.forEach((element) => (element.style.transform = ""));
    list.classList.remove("reordering");
    item.classList.remove("dragging");
    if (target !== index) {
      navigator.vibrate?.(10);
      onMove(target - index);
    }
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}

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
