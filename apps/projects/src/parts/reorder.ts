import { html } from "lit-html";
import type { DB, Fragment, Project, Task } from "../db";
import { moveRow } from "../order";

// Like the Streaks handle, capture the pointer only on the handle. The rest of
// the row remains available for native touch scrolling and normal activation.
function startDrag(event: PointerEvent, drop: (target: string) => void) {
  if (!event.isPrimary || event.button !== 0) { return; }
  const handle = event.currentTarget as HTMLButtonElement;
  delete handle.dataset["dragged"];
  const row = handle.closest("li")!;
  const siblings = [...row.parentElement!.children] as HTMLElement[];
  const index = siblings.indexOf(row);
  let target = index;
  let started = false;
  const start = event.clientY;
  handle.setPointerCapture(event.pointerId);

  const move = (pointer: PointerEvent) => {
    if (!started && Math.abs(pointer.clientY - start) < 6) { return; }
    started = true;
    handle.dataset["dragged"] = "";
    row.classList.add("order-dragging");
    siblings[target]?.removeAttribute("data-drop-edge");
    target = siblings.filter((item) => {
      const rect = item.getBoundingClientRect();
      return item !== row && pointer.clientY > rect.top + rect.height / 2;
    }).length;
    if (target !== index) {
      siblings[target]?.setAttribute("data-drop-edge", target < index ? "before" : "after");
    }
  };
  const end = (finish: Event) => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", end);
    handle.removeEventListener("lostpointercapture", end);
    handle.removeEventListener("keydown", cancel);
    row.classList.remove("order-dragging");
    siblings[target]?.removeAttribute("data-drop-edge");
    const key = siblings[target]?.dataset["orderKey"];
    if (finish.type === "pointerup" && target !== index && key && row.isConnected) { drop(key); }
  };
  const cancel = (key: KeyboardEvent) => {
    if (key.key === "Escape") { end(key); }
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("lostpointercapture", end);
  handle.addEventListener("keydown", cancel);
}

type Row = Task | Project | Fragment;

export function reorder<T extends Row>(options: {
  db: DB;
  table: Parameters<typeof moveRow>[0]["table"];
  projectId?: string | null;
  rows: T[];
  visible: T[];
  row: T;
  label: string;
  result: (message: string, error: boolean) => void;
}) {
  const { db, table, projectId = null, rows, visible, row, label, result } = options;
  if (visible.length < 2) { return ""; }
  const index = visible.indexOf(row);
  const id = `move-${table}-${row._key}`;
  const menu = `${id}-menu`;
  const move = async (offset: number) => {
    const target = visible[index + offset];
    const handle = document.getElementById(id) as HTMLButtonElement;
    if (!target || !handle || handle.dataset["moving"] !== undefined) { return; }
    handle.dataset["moving"] = "";
    try {
      await moveRow({ db, table, projectId, rows, source: row, target, after: offset > 0 });
      result(`Moved ${label} to ${index + offset + 1} of ${visible.length}.`, false);
    } catch (error) {
      result(`Could not move ${label}. ${error instanceof Error ? error.message : error}`, true);
    } finally {
      delete handle.dataset["moving"];
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) { handle.focus({ preventScroll: true }); }
      });
    }
  };
  return html`<button id=${id} type="button" class="icon-button reorder-handle"
    aria-label=${`Move ${label}`} aria-keyshortcuts="ArrowUp ArrowDown"
    title="Drag, or use the arrow keys, to reorder" popovertarget=${menu}
    @pointerdown=${(event: PointerEvent) => startDrag(event, (key) => {
      void move(visible.findIndex((item) => item._key === key) - index);
    })}
    @click=${(event: MouseEvent) => {
      const button = event.currentTarget as HTMLElement;
      if (event.detail && button.dataset["dragged"] !== undefined) { event.preventDefault(); }
    }}
    @keydown=${(event: KeyboardEvent) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") { return; }
      event.preventDefault();
      void move(event.key === "ArrowUp" ? -1 : 1);
    }}>
    <svg width="12" height="18" viewBox="0 0 12 18" aria-hidden="true" fill="currentColor">
      <circle cx="3" cy="3" r="1.5"/><circle cx="9" cy="3" r="1.5"/>
      <circle cx="3" cy="9" r="1.5"/><circle cx="9" cy="9" r="1.5"/>
      <circle cx="3" cy="15" r="1.5"/><circle cx="9" cy="15" r="1.5"/>
    </svg></button>
    <m-popover-menu id=${menu} popover anchor=${id} class="reorder-menu"
      role="group" aria-label=${`Move ${label}`}>
      ${[-1, 1].map((offset) => html`<button type="button" class="quiet-action"
        ?disabled=${!visible[index + offset]} @click=${() => {
          document.getElementById(menu)?.hidePopover();
          document.getElementById(id)?.focus();
          void move(offset);
        }}>${offset < 0 ? "Move up" : "Move down"}</button>`)}
    </m-popover-menu>`;
}
