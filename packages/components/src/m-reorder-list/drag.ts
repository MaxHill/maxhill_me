/**
 * Drag the list item that holds the handle to a new place among its
 * siblings. The other items slide aside while dragging; on drop,
 * `onMove` receives how many places the item moved (negative is up).
 */
export function startDrag(
  event: PointerEvent, handle: HTMLButtonElement, onMove: (offset: number) => void,
): void {
  if (!event.isPrimary || event.button !== 0) { return; }
  delete handle.dataset["dragged"];
  const item = handle.closest("li");
  const list = item?.parentElement;
  if (!item || !list || list.classList.contains("reordering")) { return; }
  const items = [...list.children].filter((element) => element.getClientRects().length) as
    HTMLElement[];
  const index = items.indexOf(item);
  if (index < 0) { return; }
  const rects = items.map((element) => element.getBoundingClientRect());
  const rect = rects[index]!;
  const listTop = list.getBoundingClientRect().top;
  const startY = event.clientY;
  let target = index;
  const { pointerId } = event;
  const listeners = new AbortController();
  const { signal } = listeners;

  handle.setPointerCapture(pointerId);

  const move = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== pointerId) { return; }
    const movement = moveEvent.clientY - startY;
    if (handle.dataset["dragged"] === undefined && Math.abs(movement) < 6) { return; }
    handle.dataset["dragged"] = "";
    list.classList.add("reordering");
    item.classList.add("dragging");
    const offsetY = movement + listTop - list.getBoundingClientRect().top;
    const center = rect.top + rect.height / 2 + offsetY;
    target = rects.filter((sibling, other) =>
      other !== index && sibling.top + sibling.height / 2 < center).length;
    const lift = Math.min(rects.at(-1)!.bottom - rect.bottom,
      Math.max(rects[0]!.top - rect.top, offsetY));
    item.style.transform = `translateY(${lift}px)`;
    items.forEach((element, other) => {
      if (other === index) { return; }
      const shift = other > index && other <= target ? rect.top - rects[index + 1]!.top
        : other < index && other >= target ? rect.bottom - rects[index - 1]!.bottom : 0;
      element.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  };
  const end = (finish: PointerEvent | KeyboardEvent) => {
    if ("pointerId" in finish ? finish.pointerId !== pointerId : finish.key !== "Escape") {
      return;
    }
    listeners.abort();
    if (handle.hasPointerCapture(pointerId)) { handle.releasePointerCapture(pointerId); }
    items.forEach((element) => (element.style.transform = ""));
    list.classList.remove("reordering");
    item.classList.remove("dragging");
    // A sync or filter change can replace the measured order during a drag.
    const visible = [...list.children].filter((row) => row.getClientRects().length);
    if (finish.type === "pointerup" && target !== index && list.isConnected &&
      items.length === visible.length && items.every((row, i) => row === visible[i])) {
      navigator.vibrate?.(10);
      onMove(target - index);
    }
  };
  handle.addEventListener("pointermove", move, { signal });
  handle.addEventListener("pointerup", end, { signal });
  handle.addEventListener("pointercancel", end, { signal });
  // A removed handle loses capture on the document instead of on the button.
  handle.ownerDocument.addEventListener("lostpointercapture", end, { signal, capture: true });
  handle.addEventListener("keydown", end, { signal });
}
